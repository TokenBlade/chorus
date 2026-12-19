import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { withHost, openWeb, selectChorus, send } from '../host.mjs'
import { initialize, Ledger, hold } from './ledger.mjs'
import { acceptance, checkDirectory, ledgerPath } from './paths.mjs'

const live = process.argv[2] === '--live'
const question = '请用一句话说明什么是数据库索引，单次回答不超过50字。'
const yuan = units => (units / 1e8).toFixed(8)
const balance = path => {
  const ledger = new Ledger(path)
  try {
    const { spent, pending, available } = ledger.balance()
    console.log({ spentUpperCny: yuan(spent), pendingCny: yuan(pending), availableCny: yuan(available) })
    return available
  } finally { ledger.close() }
}

async function run() {
  assert.ok(live || process.argv[2] === '--simulate')
  console.log({ destination: live ? 'api.deepseek.com' : 'SIMULATED', question,
    model: 'deepseek-flash', calls: 1, maximumCny: yuan(hold) })
  const file = readFileSync('dist/dsh-plugin-chorus-2.0.0-dev.tgz')
  assert.equal(createHash('sha256').update(file).digest('hex'),
    '0bc176eec2b8dd5aa39e7884c07df84e1f5ad875fb7e6afccaaedb5bdcb29769')
  if (live) {
    checkDirectory()
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
    assert.equal(process.env.CHORUS_PRICE_CHECK, today + '/DeepSeek-V4.1-Flash-1214/2/8')
    assert.equal(process.env.CHORUS_ALLOWED, 'api.deepseek.com')
    assert.equal(process.env.CHORUS_MAX_CALLS, '1')
    assert.ok(balance(ledgerPath) >= hold)
  }
  const smoke = {
    async configure(env, directory, args) {
      env.CHORUS_LEDGER_MODULE = resolve('tests/live/ledger.mjs')
      env.CHORUS_LEDGER = live ? ledgerPath : join(directory, 'simulated.sqlite')
      env.CHORUS_SMOKE = 'once'
      const module = live ? 'restrict' : 'simulate'
      env.NODE_OPTIONS = '--import=' + pathToFileURL(resolve('tests/live/' + module + '.mjs')).href
      if (!live) {
        initialize(env.CHORUS_LEDGER)
        env.DEEPSEEK_API_KEY = randomUUID()
      }
      // Only DSH's own credential provider opens the dedicated managed store.
      // No web profile, session data or workspace files are imported.
      const patch = join(directory, 'provider.yml')
      const credential = live ? [{ id: 'credentials', config: {
        path: join(acceptance, 'dsh', '.credentials.yaml')
      } }] : []
      writeFileSync(patch, JSON.stringify([...credential,
      { id: 'plugin-package-inventory-deepseek', config: { enabled: false } },
      { id: 'llm-deepseek', config: {
        baseURL: 'https://api.deepseek.com/anthropic', retryPolicy: { mode: 'normal', maxRetries: 0 }
      } }]), { mode: 0o600 })
      args.push('--patch', patch)
    }
  }
  await withHost(async ({ context, url, directory }) => {
    const page = await openWeb(context, url)
    await send(page, '/chorus')
    await selectChorus(page)
    await send(page, '/cho direct ' + question)
    const receipt = join(directory, 'receipt.json')
    const stop = Date.now() + (live ? 50000 : 5000)
    while (!existsSync(receipt) && Date.now() < stop) await delay(100)
    console.log('Dispatched', existsSync(join(directory, 'dispatched')) ? 1 : 0)
    if (existsSync(join(directory, 'failure'))) console.error('Driver status', readFileSync(join(directory, 'failure'), 'utf8'))
    assert.ok(existsSync(join(directory, 'dispatched')) && existsSync(receipt))
    const result = JSON.parse(readFileSync(receipt, 'utf8'))
    if (!live) {
      assert.equal(result.input, 30)
      assert.equal(result.output, 5)
      assert.equal(balance(join(directory, 'simulated.sqlite')), 5000000000 - 10000)
    }
    await send(page, '/cho show 1')
    await page.getByText(/#1 done/).first().waitFor()
    console.log('PASS', live ? 'driver only' : 'simulated billing', result)
  }, undefined, smoke)
}
try {
  await run()
} catch (error) {
  console.error('BLOCKED', live ? 'Driver unavailable or call not verified' : error.message)
  process.exitCode = live ? 2 : 1
} finally {
  if (live) balance(ledgerPath)
}
