import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'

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

export async function openWeb(context, url, first = true) {
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const response = await page.goto(url, { waitUntil: 'domcontentloaded' })
  assert.ok(response?.ok())
  if (first) await page.getByRole('button', { name: /^(继续|Continue)$/i }).click()
  const dismiss = page.getByRole('dialog').getByRole('button', {
    name: /^(关闭|Close|稍后配置|Set up later)$/i
  }).first()
  if (first || await dismiss.isVisible()) await dismiss.click()
  return page
}

export async function send(page, text) {
  const input = page.locator('[data-composer-input="true"]:visible').first()
  await input.click()
  await input.pressSequentially(text.split(' ')[0], { delay: 45 })
  if (text.includes(' ')) await page.keyboard.insertText(text.slice(text.indexOf(' ')))
  await delay(350)
  await input.press('Enter')
}

export async function selectChorus(page, title = /^Chorus [0-9a-f]{8}$/) {
  const row = page.getByText(title, { exact: true }).first()
  if (!await row.isVisible()) {
    const group = page.getByText(/^(未分组|Ungrouped)$/i).first()
    await group.waitFor()
    if (!await row.isVisible()) await group.click()
  }
  await row.click()
  const label = await row.innerText()
  await page.getByText(label, { exact: true }).nth(1).waitFor()
  return label
}

export async function withHost(run) {
  const directory = mkdtempSync(join(tmpdir(), 'chorus-web-'))
  try {
    await checkHost(directory, run)
  } catch (error) {
    throw new Error(error.message.replace(/https?:\/\/\S+/g, '[url]'))
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function checkHost(directory, run) {
  const env = {
    PATH: process.env.PATH, HOME: directory, TMPDIR: directory, LANG: 'en_US.UTF-8',
    DSH_HOME: join(directory, 'dsh'), DSH_TELEMETRY_DISABLED: '1'
  }
  execFileSync('tar', ['-xf', join(process.cwd(), 'dist/dsh-plugin-chorus-2.0.0-dev.tgz')], { cwd: directory })
  const archive = join(directory, 'package')
  const options = { cwd: directory, env }
  execFileSync('dsh', ['plugin', '--profile', 'web', 'add', archive, '--offline', '--ignore-scripts'],
    { ...options, timeout: 30000 })
  const host = spawn('dsh', ['web', '--no-open', '--host', '127.0.0.1', '--port', '0'], options)
  try {
    const url = await waitForHost(host)
    const context = await chromium.launchPersistentContext(join(directory, 'chrome'), {
      channel: 'chrome', headless: true, env, serviceWorkers: 'block'
    })
    try {
      const origin = new URL(url).origin
      await context.route('**/*', route =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
      )
      await run({ context, url, directory })
    } finally {
      await context.close()
    }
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
