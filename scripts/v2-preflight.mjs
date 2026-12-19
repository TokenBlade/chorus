import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

function checkStorage(directory) {
  const path = join(directory, 'probe.db')
  const writer = new DatabaseSync(path)
  try {
    writer.exec('PRAGMA journal_mode=WAL; CREATE TABLE replies (turn INTEGER PRIMARY KEY, body TEXT)')
    writer.prepare('INSERT INTO replies VALUES (?, ?)').run(1, '答复')
    writer.exec("BEGIN; UPDATE replies SET body = '半截'; ROLLBACK")
  } finally {
    writer.close()
  }
  const reader = new DatabaseSync(path)
  try {
    assert.equal(reader.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
    assert.equal(reader.prepare('SELECT body FROM replies WHERE turn = 1').get().body, '答复')
    console.log('PASS SQLite WAL, rollback and reopen', reader.prepare('SELECT sqlite_version() AS version').get().version)
  } finally {
    reader.close()
  }
}

function waitForHost(host) {
  return new Promise((resolve, reject) => {
    let output = ''
    const timeout = setTimeout(() => reject(new Error('DSH startup or plugin registration timed out')), 30000)
    function inspect(chunk) {
      output += chunk
      const url = output.match(/http:\/\/127\.0\.0\.1:\d+\/[^\s]*\s/)?.[0]
      if (url && output.includes('CHORUS_PLUGIN_REGISTERED')) {
        clearTimeout(timeout)
        resolve(url.trim())
      }
      if (output.length > 65536) output = output.slice(-32768)
    }
    host.stdout.on('data', inspect)
    host.stderr.on('data', inspect)
    host.once('error', reject)
    host.once('exit', code => {
      clearTimeout(timeout)
      const reason = output.includes('listen EPERM') ? 'loopback listen denied' : 'startup failed'
      reject(new Error(`DSH ${reason} (exit ${code})`))
    })
  })
}

async function checkBrowser(directory, env, url, executed) {
  const context = await chromium.launchPersistentContext(join(directory, 'chrome'), {
    channel: 'chrome', headless: !process.argv.includes('--headed'), env, serviceWorkers: 'block'
  })
  try {
    const origin = new URL(url).origin
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
    )
    const targets = ['ChatGPT', 'Claude', 'Gemini']
    await Promise.all(targets.map(async label => {
      const tab = await context.newPage()
      await tab.setContent('<button>发送</button><output></output>')
      await tab.locator('button').evaluate((button, text) => {
        button.onclick = () => { document.querySelector('output').textContent = text }
      }, label)
      await tab.locator('button').click()
      assert.equal(await tab.locator('output').textContent(), label)
      await tab.close()
    }))
    console.log('PASS Chrome parallel tabs (local fixtures only)', targets.join(', '), context.browser().version())
    const page = await context.newPage()
    let received = false
    page.on('websocket', socket => socket.on('framereceived', frame => {
      if (frame.payload.includes('CHORUS_COMMAND_OK')) received = true
    }))
    const response = await page.goto(url, { waitUntil: 'domcontentloaded' })
    assert.ok(response?.ok())
    const input = page.locator('[data-composer-input="true"]:visible').first()
    await page.getByRole('button', { name: /^(继续|Continue)$/i }).click({ timeout: 12000 })
    await page.getByRole('dialog').getByRole('button', { name: /^(关闭|Close|稍后配置|Set up later)$/i }).first().click({ timeout: 6000 })
    await input.click({ timeout: 5000 })
    await input.pressSequentially('/choruscheck', { delay: 55 })
    await page.getByText('Check local Chorus test environment', { exact: true }).first().waitFor({ timeout: 5000 })
    await input.press('Enter')
    const called = await Promise.race([executed, delay(8000, false, { ref: false })])
    assert.ok(called, 'DSH handler did not execute')
    console.log('PASS DSH Web command executed without model credentials')
    const visible = await page.getByText('CHORUS_COMMAND_OK').first()
      .waitFor({ timeout: 5000 }).then(() => true, error => {
        if (error.name === 'TimeoutError') return false
        throw error
      })
    assert.ok(received || visible, 'No browser evidence of the handler response')
    if (received) console.log('PASS Browser received command result over WebSocket')
    if (visible) {
      console.log('PASS Command result visible in new session')
    } else {
      console.warn('WARN No visible command result in new DSH session within 5s')
      if (process.argv.includes('--require-visible')) process.exitCode = 1
    }
  } finally {
    await context.close()
  }
}

async function checkHost(directory) {
  const env = {
    PATH: process.env.PATH, HOME: directory, TMPDIR: directory, LANG: 'en_US.UTF-8',
    DSH_HOME: join(directory, 'dsh'), DSH_TELEMETRY_DISABLED: '1'
  }
  const plugin = fileURLToPath(new URL('./preflight-plugin', import.meta.url))
  const options = { cwd: directory, env }
  execFileSync('dsh', ['plugin', '--profile', 'web', 'add', plugin, '--offline', '--ignore-scripts'],
    { ...options, timeout: 30000 })
  const host = spawn('dsh', ['web', '--no-open', '--host', '127.0.0.1', '--port', '0'], options)
  try {
    const executed = new Promise(resolve => {
      host.stdout.on('data', chunk => {
        if (chunk.includes('CHORUS_HANDLER_CALLED')) resolve(true)
      })
    })
    const url = await waitForHost(host)
    console.log('PASS DSH Web loopback and plugin registration')
    await checkBrowser(directory, env, url, executed)
  } finally {
    if (host.pid && host.exitCode === null && !host.signalCode) {
      const stopped = once(host, 'exit')
      host.kill('SIGTERM')
      const timeout = setTimeout(() => host.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(timeout)
    }
  }
}

const directory = mkdtempSync(join(tmpdir(), 'chorus-preflight-'))
try {
  checkStorage(directory)
  await checkHost(directory)
} catch (error) {
  console.error('FAIL', error.message.replace(/\S*token=\S+/g, '[redacted]'))
  process.exitCode = 1
} finally {
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
}
