import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { budget, hold, Ledger, initialize, context, output } from './live/ledger.mjs'
import { singleRequest } from './live/gate.mjs'
import { apply } from './live/driver/index.js'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'chorus-ledger-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const path = join(dir, 'budget.sqlite')
  initialize(path)
  return { dir, path }
}

test('shared cap with two simultaneous processes and one slot left', async t => {
  const { path } = fixture(t)
  const ledger = new Ledger(path)
  const count = Math.floor(budget / hold)
  for (let i = 1; i < count; i++) ledger.reserve('hold-' + i)
  ledger.close()
  const codes = await Promise.all(['first','second'].map(id => {
    const child = spawn(process.execPath, ['--input-type=module','-e',
      "import {Ledger} from './tests/live/ledger.mjs';const l=new Ledger(process.argv[1]);try{l.reserve(process.argv[2])}catch(e){process.exitCode=e.message.includes('insufficient')?2:3}finally{l.close()}", path, id])
    return once(child, 'exit').then(([code]) => code)
  }))
  assert.deepEqual(codes.sort(), [0,2])
  const reopened = new Ledger(path)
  assert.deepEqual(reopened.balance(), { spent: 0, pending: count * hold, available: budget - count * hold })
  assert.throws(() => reopened.reserve('extra'), /insufficient/)
  reopened.close()
})

test('unknown, out-of-range or partial counters retain reservation; settlement is once', t => {
  const { path } = fixture(t)
  const ledger = new Ledger(path)
  ledger.reserve('a')
  assert.throws(() => ledger.reserve('a'))
  for (const usage of [undefined, {}, { inputTokens: 1, outputTokens: 1 },
    { inputTokens: context + 1, outputTokens: 1, totalTokens: context + 2 },
    { inputTokens: 1, outputTokens: output + 1, totalTokens: output + 2 }])
    assert.equal(ledger.settle('a', usage), false)
  assert.equal(ledger.balance().pending, hold)
  assert.equal(ledger.pending('a'), hold)
  assert.equal(ledger.pending('b'), undefined)
  const known = { inputTokens: 20, cacheReadTokens: 10, outputTokens: 4, totalTokens: 34 }
  assert.equal(ledger.settle('a', known), true)
  assert.equal(ledger.pending('a'), undefined)
  assert.throws(() => ledger.settle('a', known))
  assert.deepEqual(ledger.balance(), { spent: 7240, pending: 0, available: budget - 7240 })
  ledger.close()
  assert.throws(() => initialize(path))
  assert.throws(() => new Ledger(path + '.missing'))
  writeFileSync(path + '.bad', 'bad', { mode: 0o600 })
  assert.throws(() => new Ledger(path + '.bad'))
})

const question = '请用一句话说明什么是数据库索引，单次回答不超过50字。'
test('one allowed text-only request, no other route, redirects, tools or retry', async () => {
  const url = 'https://api.deepseek.com/anthropic/v1/messages'
  const message = { role: 'user', content: [{ type: 'text', text: question }] }
  const options = change => ({ method: 'POST', redirect: 'error', body: JSON.stringify({
    model: 'deepseek-flash', stream: true, max_tokens: 512, thinking: { type: 'disabled' }, messages: [message], ...change
  }) })
  let calls = 0
  const gated = singleRequest(async () => { calls++; throw Error('network') }, () => {})
  for (const change of [{ model: 'different' }, { max_tokens: 513 }, { tools: [{}] },
    { dsh_plugin_packages: [] }, { system: 'extra' }, { messages: [message, message] }]) await assert.rejects(gated(url, options(change)))
  await assert.rejects(gated('https://example.invalid', options()))
  await assert.rejects(gated(url, { ...options(), redirect: 'follow' }))
  assert.equal(calls, 0)
  await assert.rejects(gated(url, options()), /network/)
  await assert.rejects(gated(url, options()), /allowance/)
  assert.equal(calls, 1)
})

test('fake DSH observes durable hold before dispatch, no second charge on replay', async t => {
  const { path, dir } = fixture(t)
  const previous = { ...process.env }
  t.after(() => { process.env = previous })
  Object.assign(process.env, { HOME: dir, CHORUS_LEDGER: path, CHORUS_SMOKE: 'once',
    CHORUS_LEDGER_MODULE: resolve('tests/live/ledger.mjs') })
  let driver, calls = 0
  await apply({
    provide(_, service) { driver = service.driver },
    llm: { async *stream(options) {
      const ledger = new Ledger(path)
      assert.equal(ledger.balance().pending, hold)
      ledger.close()
      assert.equal(options.provider, 'deepseek-official')
      assert.equal(options.maxTokens, 512)
      calls++
      yield { type: 'block-end', block: { type: 'text', text: 'fixture' } }
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } }
  })
  const input = { kind: 'direct', question, history: [], materials: [] }
  await assert.rejects(driver.generate({ ...input, history: [{}] }))
  assert.equal(await driver.generate(input), 'fixture')
  await assert.rejects(driver.generate(input))
  assert.equal(calls, 1)
  const ledger = new Ledger(path)
  assert.equal(ledger.balance().spent, 2800)
  ledger.close()
})
