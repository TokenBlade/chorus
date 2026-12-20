import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setImmediate as tick } from 'node:timers/promises'
import { Chorus, SQLiteStore } from '../src/index.ts'

class Clock {
  t = 0
  timers = new Map()
  now() { return this.t }
  after(ms, fn) {
    this.timers.set(fn, this.t + ms)
    return () => this.timers.delete(fn)
  }
  advance(ms) {
    this.t += ms
    for (const [fn, at] of this.timers) if (at <= this.t) fn()
  }
}

function complete({ service, thread, request, attempt }) {
  return { received: 'yes', generated: 'yes', collected: 'yes',
    answer: { service, thread, request, message: attempt, body: 'reply ' + service,
      quality: 'complete', url: 'https://example.invalid/' + request } }
}

function fixture(t, execute = complete, generate = () => 'summary') {
  const dir = mkdtempSync(join(tmpdir(), 'chorus-core-'))
  const path = join(dir, 'v2.db')
  const store = new SQLiteStore(path)
  const session = store.createSession()
  const clock = new Clock()
  const requests = [], calls = []
  const browser = { async execute(r) { requests.push(r); return execute(r) } }
  const driver = { model: 'fake', async generate(x) { calls.push(x); return generate(x) } }
  const c = new Chorus({ store, browser, driver, clock })
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { store, session, c, requests, calls, clock, path, browser, driver }
}

test('transaction failure before submit or attempt never reaches transport', async t => {
  const { store, c, session, path, requests, calls } = fixture(t)
  const db = new DatabaseSync(path)
  try {
    db.exec("CREATE TRIGGER refuse BEFORE INSERT ON turns BEGIN SELECT RAISE(ABORT,'full'); END")
    assert.throws(() => c.query(session, 'test', ['A']), /full/)
    assert.throws(() => c.direct(session, 'test'), /full/)
    assert.deepEqual(store.history(session), [])
    assert.equal(db.prepare('SELECT count(*) n FROM threads').get().n, 0)
    db.exec("DROP TRIGGER refuse; CREATE TRIGGER stop BEFORE INSERT ON attempts BEGIN SELECT RAISE(ABORT,'full'); END")
    await assert.rejects(c.query(session, 'test', ['A']).done, /full/)
    assert.equal(requests.length + calls.length, 0)
  } finally { db.close() }
})

test('parallel services, serialized thread, direct history and no recipient expansion', async t => {
  const gate = Promise.withResolvers()
  const { c, session, store, requests, calls } = fixture(t, async r => {
    if (r.service === 'A') await gate.promise
    return complete(r)
  })
  const first = c.query(session, 'first', ['A', 'B'])
  const second = c.query(session, 'second', ['A'])
  await tick()
  assert.deepEqual(requests.map(r => r.service), ['A', 'B'])
  assert.equal(store.read(first.id).replies[0].service, 'B')
  gate.resolve()
  await Promise.all([first.done, second.done])
  assert.equal(requests[2].thread, requests[0].thread)
  assert.equal(requests[2].previousRequest, requests[0].request)
  assert.notEqual(requests[2].request, requests[0].request)
  await c.direct(session, 'explain').done
  assert.equal(requests.length, 3)
  assert.deepEqual(calls.at(-1).history.map(x => x.question), ['first', 'second'])
  assert.throws(() => c.query(session, 'empty', []))
  assert.throws(() => c.query(session, 'repeat', ['A', 'A']))
})

test('lost submission verified twice, no blind resend or fabricated synthesis', async t => {
  const { c, store, session, requests, calls } = fixture(t, () => { throw Error('lost') })
  const job = c.query(session, 'verify', ['A'])
  await job.done
  const { attempts, output } = store.read(job.id)
  assert.deepEqual(requests.map(r => r.operation), ['send', 'verify', 'verify'])
  assert.deepEqual(attempts.map(a => [a.received, a.generated, a.collected]),
    Array(3).fill(['unknown', 'unknown', 'unknown']))
  assert.equal(output.status, 'empty')
  assert.equal(calls.length, 0)
})

test('positive delivery evidence prevents resends, incomplete versions remain traceable', async t => {
  const { c, store, session, calls } = fixture(t, r => {
    if (r.operation === 'send') return { received: 'yes', generated: 'unknown', collected: 'no', recoverable: true }
    const result = complete(r)
    if (r.operation === 'observe') {
      result.answer.quality = 'incomplete'
      result.answer.body = 'fragment'
      result.recoverable = true
    }
    return result
  })
  const job = c.query(session, 'collect', ['A'])
  await job.done
  const { attempts, replies, output } = store.read(job.id)
  assert.deepEqual(attempts.map(a => a.operation), ['send', 'observe', 'collect'])
  assert.deepEqual(replies.map(r => r.attempt), attempts.slice(1).map(a => a.attempt))
  assert.deepEqual(replies.map(r => r.body), ['fragment', 'reply A'])
  assert.deepEqual(output.selected, [replies[1].id])
  assert.deepEqual(calls[0].materials, [{ service: 'A', body: 'reply A' }])
})

test('identity mismatch and empty final bodies never admitted', async t => {
  const { c, session, calls, store } = fixture(t, req => {
    const e = complete(req)
    if (req.service === 'A') e.answer.request = 'old'
    else e.answer.body = ' '
    return e
  })
  const job = c.query(session, 'test', ['A', 'B'])
  await job.done
  assert.equal(calls.length, 0)
  assert.equal(store.read(job.id).replies[0].quality, 'incomplete')
  assert.equal(store.read(job.id).output.missing.length, 2)
})

test('three confirmed non-deliveries per service exhaust independent retries', async t => {
  const { c, session, requests, store } = fixture(t, () => ({
    received: 'no', generated: 'no', collected: 'no', recoverable: true
  }))
  const job = c.query(session, 'retry', ['A', 'B'])
  await job.done
  assert.equal(requests.length, 6)
  assert.ok(requests.every(r => r.operation === 'send'))
  for (const service of ['A', 'B'])
    assert.deepEqual(store.read(job.id).attempts.filter(a => a.service === service).map(a => a.number), [1,2,3])
})

test('deadline shared across retries, no waiting for hung adapter or late revision', async t => {
  const gate = Promise.withResolvers()
  const { c, session, clock, store, calls, requests } = fixture(t, async r => {
    if (r.service === 'B') {
      if (requests.filter(x => x.service === 'B').length === 1) {
        clock.advance(150000)
        return { received: 'no', generated: 'no', collected: 'no', recoverable: true }
      }
      await gate.promise
    }
    return complete(r)
  })
  const job = c.query(session, 'late', ['A','B'])
  await tick()
  clock.advance(29999)
  assert.equal(store.read(job.id).output, undefined)
  clock.advance(1)
  await job.done
  assert.equal(store.read(job.id).output.trigger, 'deadline')
  gate.resolve()
  await job.archived
  assert.equal(store.read(job.id).replies.length, 2)
  assert.deepEqual(calls[0].materials.map(r => r.service), ['A'])
  assert.ok(requests.every(r => r.deadline === 180000))
  assert.equal(clock.timers.size, 0)
})

test('manual freeze, completion and a second SQLite connection share one claim', async t => {
  const gate = Promise.withResolvers()
  const { c, path, store, session, calls, browser, driver, clock } = fixture(t, async r => {
    if (r.service === 'B') await gate.promise
    return complete(r)
  }, () => { throw Error('model response lost') })
  const job = c.query(session, 'freeze', ['A','B'])
  await tick()
  const another = new SQLiteStore(path)
  try {
    const other = new Chorus({ store: another, browser, driver, clock })
    const pending = [c.now(job.id), other.now(job.id), c.now(job.id)]
    gate.resolve()
    clock.advance(180000)
    await Promise.all([...pending, job.done, job.archived])
    const { output, replies } = store.read(job.id)
    assert.equal(calls.length, 1)
    assert.equal(output.trigger, 'manual')
    assert.equal(output.status, 'unknown')
    assert.deepEqual(output.selected, [replies[0].id])
    assert.equal(replies.length, 2)
    assert.deepEqual(output.missing, [{ service: 'B', reason: 'pending' }])
  } finally { another.close() }
})

test('no driver required, manual freeze can be requested after archive', async t => {
  const { store, session, browser } = fixture(t)
  const c = new Chorus({ store, browser })
  const job = c.query(session, 'no summary', ['B'], false)
  await job.done
  assert.equal(store.read(job.id).output, undefined)
  await c.now(job.id)
  assert.equal(store.read(job.id).output.status, 'disabled')
  assert.equal(store.read(job.id).replies.length, 1)
})

test('repeat production migrations and reopen after SIGKILL with no replay', async t => {
  const { store, session, path, c, requests } = fixture(t)
  const job = c.query(session, 'saved', ['A'])
  await job.done
  const saved = store.read(job.id)
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./crash.mjs', import.meta.url)), path, session], { timeout: 5000 })
  assert.equal(child.signal, 'SIGKILL')
  const recovered = new SQLiteStore(path)
  try {
    const [first, interrupted] = recovered.history(session)
    assert.deepEqual(first, saved)
    assert.equal(interrupted.attempts.length, 1)
    assert.equal(interrupted.attempts[0].received, 'unknown')
    assert.equal(interrupted.attempts[0].finished, undefined)
    assert.equal(requests.length, 1)
  } finally { recovered.close() }
})

test('a later negative observation cannot undo earlier acceptance', async t => {
  const { c, session, requests } = fixture(t, r => ({
    received: r.operation === 'send' ? 'yes' : 'no',
    generated: 'unknown', collected: 'unknown', recoverable: true
  }))
  await c.query(session, 'ambiguous', ['A']).done
  assert.deepEqual(requests.map(r => r.operation), ['send', 'observe'])
})

test('a pending response cannot cause another invocation after reopening', async t => {
  const { c, session, store, driver, browser, path, calls } = fixture(t)
  const job = c.query(session, 'claimed', ['A'], false)
  await job.done
  store.claim(job.id, 'manual', 1, driver.model)
  const another = new SQLiteStore(path)
  try {
    await new Chorus({ store: another, driver, browser }).now(job.id)
    assert.equal(calls.length, 0)
    assert.equal(another.read(job.id).output.status, 'pending')
  } finally { another.close() }
})
