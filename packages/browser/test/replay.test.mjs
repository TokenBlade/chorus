import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Chorus, SQLiteStore } from '../../core/src/index.ts'
import { sites, prompts, runFive } from '../src/acceptance.ts'
import { openReplay } from '../src/replay.ts'
import { siteAdapter } from '../src/adapter.ts'
import { Journal, binding } from '../src/journal.ts'
import { layouts } from '../src/layouts.ts'
import { openRegistered, openTestProfile } from '../src/profile.ts'
import { replaySite } from './replay-site.mjs'

function request(service, overrides) {
  return { service, thread: randomUUID(), turn: randomUUID(), attempt: randomUUID(), request: randomUUID(),
    operation: 'send', question: '相同问题\n第二行 <测试> & "引号"', deadline: Date.now() + 10000, ...overrides }
}

async function setup(t) {
  const server = await replaySite()
  const dir = await mkdtemp(join(tmpdir(), 'chorus-replay-'))
  const store = new SQLiteStore(join(dir, 'test.sqlite'))
  let chrome
  const browser = { execute: (...args) => chrome.execute(...args) }
  const engine = new Chorus({ store, browser })
  const restart = async () => {
    await chrome?.close()
    chrome = await openReplay(server.origins, dir)
  }
  t.after(async () => {
    await chrome?.close()
    store.close()
    await server.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  await restart()
  return { ...server, restart, browser, engine, store }
}

test('loopback isolation rejects public, credentialed, ambiguous and overlapping origins', async () => {
  const origins = { ChatGPT: 'http://127.0.0.1:10', Claude: 'http://127.0.0.1:11', Gemini: 'http://127.0.0.1:12' }
  for (const Claude of ['https://example.org', 'http://127.0.0.1:10@localhost', origins.Gemini, undefined])
    await assert.rejects(openReplay({ ...origins, Claude }), /origin/)
})

test('dedicated profile rechecks account before click and reopens only the original thread', async t => {
  const site = 'ChatGPT'
  const server = await replaySite()
  const dir = await mkdtemp(join(tmpdir(), 'chorus-profile-'))
  let connection
  t.after(async () => {
    await connection?.close()
    await server.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  await assert.rejects(openRegistered(site, dir), /Unavailable/)
  await assert.rejects(openTestProfile(site, dir, 'https://example.org', async () => true), /loopback/)
  const open = check => openTestProfile(site, dir, server.origins[site], check)
  await assert.rejects(open(async () => false), /verification/)
  let checks = 0
  connection = await open(async () => ++checks !== 3)
  const pending = request(site)
  assert.equal((await connection.browser.execute(pending)).reason, 'needs-user')
  let gates = 0
  const frozen = await connection.browser.execute(request(site, { thread: pending.thread }), () => ++gates === 1)
  assert.equal(frozen.reason, 'frozen')
  assert.equal(gates, 2)
  assert.equal(server.submissions.length, 0)
  const signedIn = async page => await page.title() === 'Local ChatGPT'
  const first = request(site, { thread: pending.thread })
  const one = await connection.browser.execute(first)
  assert.equal(one.collected, 'yes')
  await connection.close()
  connection = await open(signedIn)
  assert.equal((await connection.browser.execute(first)).reason, 'duplicate')
  const two = await connection.browser.execute(request(site, { thread: first.thread }))
  assert.equal(two.answer.url, one.answer.url)
  assert.equal((await connection.browser.execute(first)).reason, 'duplicate')
  assert.equal(server.submissions.length, 2)
})

test('body locator timeout during receipt verification is terminal, not a format retry', async t => {
  const origin = 'http://127.0.0.1:1234'
  const url = origin + '/c/example'
  const r = request('ChatGPT', { operation: 'verify' })
  const journal = new Journal(':memory:')
  t.after(() => journal.close())
  journal.reserve(r.thread, undefined, { request: r.request, binding: binding(origin, r), baseline: [], url })
  const row = { locator: () => row, nth: () => row, async evaluate() {
    throw Object.assign(Error('body disappeared'), { name: 'TimeoutError' })
  } }
  const page = { async goto() {}, locator: () => row, evaluate: async () => ({
    url, ids: ['user','reply'], question: r.question, done: true, size: 4
  }) }
  const browser = siteAdapter({ origin, service: r.service, layout: layouts.ChatGPT, open: async () => page }, journal)
  const result = await browser.execute(r)
  assert.equal(result.received, 'yes')
  assert.equal(result.reason, 'deadline')
  assert.equal(result.recoverable, false)
})

test('three independent layouts × five questions with durable thread mapping and no driver', async t => {
  const { engine, store, submissions, scenarios, restart, origins } = await setup(t)
  const sessions = new Map()
  const urls = new Map()
  const messages = new Set()
  for (const [i, prompt] of prompts.entries()) {
    if (i === 1) await restart()
    if (i === 2) for (const service of sites) scenarios.set(service, { mode: 'variant' })
    if (!sessions.has(prompt.thread)) sessions.set(prompt.thread, store.createSession())
    const job = engine.query(sessions.get(prompt.thread), prompt.question, sites)
    await job.archived
    const { attempts, replies, output } = store.read(job.id)
    assert.equal(output.status, 'disabled')
    assert.equal(attempts.length, sites.length)
    assert.equal(replies.length, sites.length, JSON.stringify(attempts.map(a => a.reason)))
    assert.equal(submissions.length, sites.length * (i+1))
    for (const service of sites) {
      const sub = submissions.slice(-3).find(s => s.service === service)
      const reply = replies.find(r => r.service === service)
      assert.equal(sub.question, prompt.question)
      assert.equal(reply.url, origins[service] + sub.thread)
      assert.equal(reply.quality, 'complete')
      assert.ok(!messages.has(reply.message))
      messages.add(reply.message)
      if (urls.has(reply.thread)) assert.equal(reply.url, urls.get(reply.thread))
      urls.set(reply.thread, reply.url)
      assert.ok(reply.body.includes(service) && reply.body.includes('    run()') &&
        reply.body.includes('| 键 | 42 |') && reply.body.includes('$x^2 + y^2$') &&
        reply.body.endsWith('END-完整'))
    }
  }
  assert.equal(urls.size, 9)
  assert.equal(new Set(urls.values()).size, 9)
})

test('acceptance command engine binds durable targets and stops after a blocked smoke test', async t => {
  const { browser, store, submissions, scenarios } = await setup(t)
  const grants = sites.map(site => ({
    site, scope: 'submit-followup-extract', permissionReference: 'loopback-only', loggedIn: true, browser
  }))
  await assert.rejects(runFive(grants, store, 16), /Invalid campaign/)
  await assert.rejects(runFive([grants[0], grants[0]], store, 10), /Invalid campaign/)
  await assert.rejects(runFive([grants[0], { ...grants[1], loggedIn: false }], store, 10), /Missing permission/)
  assert.equal(submissions.length, 0)
  scenarios.set('Claude', { mode: 'blocked' })
  const failed = await runFive([grants[1]], store, 5)
  assert.equal(failed.length, 1)
  assert.equal(failed[0].attempts[0].reason, 'needs-user')
  assert.equal(submissions.length, 0)
  scenarios.clear()
  const rounds = await runFive(grants, store, 15)
  assert.equal(submissions.length, 15)
  assert.equal(rounds.length, 5)
  for (const [i, round] of rounds.entries()) {
    assert.equal(round.question, prompts[i].question)
    assert.equal(round.output, undefined)
    assert.deepEqual(round.replies.map(r => r.service).sort(), sites)
    assert.equal(round.attempts.length, 3)
    assert.ok(round.replies.every(r => r.quality === 'complete'))
  }
})

test('same text, restarted Chrome, old IDs, duplicate replies and changed threads', async t => {
  const { browser, scenarios, restart, submissions } = await setup(t)
  const first = sites.map(service => request(service))
  const missing = await browser.execute({ ...first[0], previousRequest: randomUUID() })
  assert.equal(missing.reason, 'missing-history')
  assert.equal(submissions.length, 0)
  const one = await Promise.all(first.map(r => browser.execute(r)))
  assert.deepEqual(one.map(e => e.collected), ['yes','yes','yes'])
  await restart()
  for (const r of first) {
    assert.equal((await browser.execute(r)).reason, 'duplicate')
    assert.equal((await browser.execute({ ...r, operation: 'verify', question: 'different' })).reason, 'unknown-request')
  }
  assert.equal(submissions.length, 3)
  const sendAgain = () => Promise.all(first.map(r => browser.execute(request(r.service, { thread: r.thread }))))
  const two = await sendAgain()
  for (const [i, e] of two.entries()) {
    assert.equal(e.answer.url, one[i].answer.url)
    assert.notEqual(e.answer.message, one[i].answer.message)
    assert.equal(e.answer.body, one[i].answer.body)
  }
  for (const [i, mode] of ['stale','duplicate','wrong-thread'].entries()) scenarios.set(sites[i], { mode })
  const three = await sendAgain()
  assert.deepEqual(three.map(e => e.reason), ['identity','identity','wrong-thread'])
  assert.ok(three.every(e => !e.answer))
  await restart()
  assert.ok((await sendAgain()).every(e => e.reason === 'unresolved-thread'))
  assert.equal(submissions.length, 9)
})

test('nine simultaneous threads keep identical questions separate across two restarts', async t => {
  const { engine, store, restart, submissions } = await setup(t)
  const sessions = Array.from({ length: 3 }, () => store.createSession())
  const urls = new Map()
  const messages = new Set()
  for (let step = 0; step < 3; step++) {
    if (step) await restart()
    const jobs = sessions.flatMap(session => [0, 1].map(() =>
      engine.query(session, '重复问题，给出两种方案。', sites, false)))
    await Promise.all(jobs.map(job => job.archived))
    for (const job of jobs) {
      const { targets, replies, attempts } = store.read(job.id)
      assert.equal(attempts.length, 3)
      assert.equal(replies.length, 3)
      for (const target of targets) {
        const reply = replies.find(r => r.service === target.service)
        assert.equal(reply.thread, target.thread)
        assert.equal(reply.request, target.request)
        assert.ok(!messages.has(reply.message))
        messages.add(reply.message)
        if (urls.has(target.thread)) assert.equal(reply.url, urls.get(target.thread))
        else urls.set(target.thread, reply.url)
        assert.ok(reply.body.includes(target.service))
        assert.equal(reply.quality, 'complete')
      }
    }
    assert.equal(submissions.length, (step + 1) * 18)
  }
  assert.equal(messages.size, 54)
  assert.equal(urls.size, 9)
  assert.equal(new Set(urls.values()).size, 9)
})

test('only re-collect an unreadable reply, no retransmission, fail closed on unhandled markup', async t => {
  const { engine, store, scenarios, submissions } = await setup(t)
  scenarios.set('ChatGPT', { mode: 'repair' })
  scenarios.set('Claude', { mode: 'malformed' })
  scenarios.set('Gemini', { mode: 'blocked' })
  const job = engine.query(store.createSession(), '测试修复', sites)
  await job.archived
  const { attempts, replies } = store.read(job.id)
  assert.deepEqual(submissions.map(s => s.service).sort(), ['ChatGPT', 'Claude'])
  assert.deepEqual(replies.map(r => r.service), ['ChatGPT'])
  assert.ok(replies[0].body.endsWith('END-完整'))
  for (const service of ['ChatGPT','Claude']) {
    const records = attempts.filter(a => a.service === service)
    assert.ok(records.length >= 2 && records.length <= 3)
    assert.equal(records[0].generated, 'yes')
    assert.equal(records[0].reason, 'format')
    assert.ok(records.slice(1).every(a => a.operation === 'collect'))
  }
  assert.equal(attempts.find(a => a.service === 'Gemini').reason, 'needs-user')
})

test('no send on ambiguous controls or freeze, never promote a stalled fragment', async t => {
  const { browser, scenarios, submissions } = await setup(t)
  scenarios.set('ChatGPT', { mode: 'ambiguous' })
  scenarios.set('Gemini', { mode: 'truncated' })
  const states = await Promise.all([
    browser.execute(request('ChatGPT')),
    browser.execute(request('Claude'), () => false),
    browser.execute(request('Gemini', { deadline: Date.now() + 2500 }))
  ])
  assert.deepEqual(states.map(e => e.reason), ['ambiguous-controls', 'frozen', 'deadline'])
  assert.ok(states.every(e => !e.answer))
  assert.equal(states[2].received, 'yes')
  assert.deepEqual(submissions.map(s => s.service), ['Gemini'])
})
