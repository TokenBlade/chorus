import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { LocalChrome } from '../src/index.ts'
import { expected, site } from './site.mjs'

test('reject external origins before starting Chrome', async () => {
  for (const origin of ['https://example.org', 'http://127.0.0.1:8080/path', 'http://127.0.0.1:99@localhost'])
    await assert.rejects(LocalChrome.open(origin), /local test/)
})

test('Chrome paired chat pages', { timeout: 60000 }, async t => {
  const server = await site()
  const chrome = await LocalChrome.open(server.origin).catch(async e => { await server.close(); throw e })
  const targets = ['A', 'B'].map(service => ({ service, thread: randomUUID() }))
  try {
    for (const mode of ['normal','stream','shrink','short','repeat','old','wrong','closed','timeout','semantic','mixed','missing','continue']) {
      await t.test(mode, async () => {
        const turn = randomUUID()
        const question = ['repeat', 'old'].includes(mode) ? '同一个问题' : '合成问题 ' + mode
        const start = server.submissions.length
        const requests = targets.map(target => {
          server.scenarios.set(target.service, { mode })
          return { ...target, turn, attempt: randomUUID(), request: randomUUID(), operation: 'send',
            question, deadline: Date.now() + (mode === 'timeout' ? 1400 : 5000) }
        })
        const pending = Promise.all(requests.map(r => chrome.execute(r)))
        if (mode === 'closed') {
          for (let i = 0; i < 100 && server.submissions.length < start + 2; i++) await delay(20)
          await Promise.all(requests.map(r => chrome.closeTab(r.thread)))
        }
        const results = await pending
        const current = server.submissions.slice(start)
        assert.equal(current.length, 2)
        const failure = { wrong: 'identity', closed: 'closed', timeout: 'deadline',
          semantic: 'needs-user', mixed: 'needs-user', missing: 'incomplete', shrink: 'incomplete', short: 'incomplete' }[mode]
        for (const [index, r] of requests.entries()) {
          const sent = current.find(x => x.service === r.service)
          assert.equal(sent.request, r.request)
          assert.equal(sent.thread, r.thread)
          assert.equal(sent.question, question)
          const actions = server.actions.filter(x => x.request === r.request)
          assert.equal(actions.length, mode === 'continue' ? 1 : 0)
          const result = results[index]
          assert.equal(result.reason, failure)
          if (failure) {
            if (mode !== 'closed') assert.equal(result.received, mode === 'wrong' ? 'unknown' : 'yes')
            if (failure === 'incomplete') assert.equal(result.recoverable, true)
            assert.notEqual(result.collected, 'yes')
            assert.notEqual(result.answer?.quality, 'complete')
            if (mode === 'shrink' || mode === 'short') {
              const retry = await chrome.execute({ ...r, operation: 'collect', attempt: randomUUID() })
              assert.equal(retry.answer.quality, 'incomplete')
            }
          } else {
            assert.equal(result.collected, 'yes')
            assert.deepEqual(result.answer, {
              service: r.service, request: r.request, thread: r.thread, message: sent.message,
              quality: 'complete', body: expected,
              url: server.origin + '/chat?' + new URLSearchParams({
                service: r.service, thread: r.thread, request: r.request
              })
            })
            assert.equal((await chrome.execute(r)).reason, 'duplicate')
          }
        }
        assert.equal(server.submissions.length, start + 2)
      })
    }
    assert.equal(server.submissions.length, 26)
    assert.equal(server.actions.length, 2)
  } finally {
    try { await chrome.close() } finally { await server.close() }
    assert.equal(existsSync(chrome.directory), false)
  }
})
