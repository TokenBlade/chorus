import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SQLiteStore } from '../packages/core/src/index.ts'
import { replaySite } from '../packages/browser/test/replay-site.mjs'
import { withHost, openWeb, send, selectChorus } from './host.mjs'

const services = ['ChatGPT', 'Claude', 'Gemini']
const token = () => randomBytes(6).toString('hex')

async function withReplay(t, run) {
  const server = await replaySite()
  t.after(() => server.close())
  assert.deepEqual(Object.keys(server.origins).sort(), services)
  for (const origin of Object.values(server.origins)) assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const marker = token()
  await withHost(async ({ context, url, directory }) => {
    const page = await openWeb(context, url)
    await send(page, '/chorus')
    await selectChorus(page)
    const events = name => readFileSync(join(directory, 'events.jsonl'), 'utf8').trim()
      .split('\n').map(line => JSON.parse(line)).filter(row => !name || row.event === name)
    const store = new SQLiteStore(join(directory, 'dsh', 'chorus-v2', 'records.sqlite'))
    try {
      async function queue(ordinal, command) {
        await send(page, '/cho ' + command)
        const receipt = await page.getByText('Queued #' + ordinal + ' · ').first().innerText()
        const id = receipt.match(/Queued #\d+ · ([0-9a-f-]{36})/)?.[1]
        assert.ok(id, 'Missing turn ID in the DSH receipt')
        return id
      }
      async function submit(ordinal, command) {
        const id = await queue(ordinal, command)
        // A show command before the freeze can also display "record".
        return t.waitFor(() => {
          const turn = store.read(id)
          if (turn.auto) assert.equal(turn.output?.status, 'done')
          else assert.ok(turn.replies.some(r => r.quality === 'complete'))
          return turn
        }, { timeout: 20000, interval: 100 })
      }
      await run({ page, server, events, submit, marker, queue, store })
    } finally {
      store.close()
    }
  }, { origins: server.origins, marker })
}

test('DSH Web summarizes three loopback replies and records a Gemini-only follow-up', async t => {
  await withReplay(t, async ({ page, server, events, submit, marker }) => {
    const sources = { ChatGPT: 'SOURCEA_' + marker, Claude: 'SOURCEB_' + marker, Gemini: 'SOURCEC_' + marker }
    for (const service of services) server.scenarios.set(service, { marker: sources[service] })
    const question = 'QUESTION_' + marker
    const first = await submit(1, 'ask ChatGPT,Claude,Gemini ' + question)
    assert.deepEqual(server.submissions.map(s => s.service).sort(), services)
    assert.ok(server.submissions.every(s => s.question === question))
    assert.equal(first.output.trigger, 'complete')
    assert.deepEqual(first.output.missing, [])
    assert.equal(first.replies.length, 3)
    assert.deepEqual(first.output.selected.toSorted(), first.replies.map(r => r.id).sort())
    assert.deepEqual(events('chorus').map(e => e.markers.toSorted()), [[question, ...Object.values(sources)].sort()])
    await send(page, '/cho show 1')
    await page.getByText('SUMMARY_' + marker).first().waitFor()
    await send(page, '/cho sources 1')
    for (const service of services) {
      const reply = first.replies.find(r => r.service === service)
      const submission = server.submissions.find(s => s.service === service)
      assert.equal(reply.url, server.origins[service] + submission.thread)
      assert.ok(reply.body.includes(sources[service]))
      assert.deepEqual(events('material-' + service).map(e => e.markers), [[sources[service]]])
      await page.getByText([service, 'complete', 'included', reply.id, reply.attempt].join(' · ')).first().waitFor()
      await send(page, '/cho read 1 ' + service)
      await page.getByText(sources[service]).first().waitFor()
    }

    const previous = server.submissions.find(s => s.service === 'Gemini')
    assert.ok(previous.thread)
    const beforeRecord = events()
    const followUp = 'QUESTION_' + token()
    const next = 'SOURCEC_' + token()
    server.scenarios.set('Gemini', { marker: next })
    const second = await submit(2, 'record Gemini ' + followUp)
    assert.equal(second.auto, false)
    assert.equal(second.output, undefined)
    assert.deepEqual(second.targets.map(s => s.service), ['Gemini'])
    assert.equal(second.replies.length, 1)
    const original = first.replies.find(r => r.service === 'Gemini')
    assert.equal(second.replies[0].thread, original.thread)
    assert.equal(second.replies[0].url, original.url)
    assert.notEqual(second.replies[0].message, original.message)
    assert.ok(second.replies[0].body.includes(next))
    assert.ok(!second.replies[0].body.includes(sources.Gemini))
    await send(page, '/cho read 2 Gemini')
    await page.getByText(next).first().waitFor()
    assert.equal(server.submissions.length, 4)
    const last = server.submissions.at(-1)
    assert.equal(last.service, 'Gemini')
    assert.equal(last.question, followUp)
    assert.equal(last.thread, previous.thread)
    assert.deepEqual(events(), beforeRecord)
  })
})

test('DSH Web freezes on demand and archives late Gemini without changing the summary', async t => {
  await withReplay(t, async ({ page, server, events, marker, queue, store }) => {
    const fast = 'SOURCEA_' + marker
    const late = 'SOURCEC_' + marker
    server.scenarios.set('ChatGPT', { marker: fast })
    server.scenarios.set('Gemini', { marker: late, ms: 5000 })
    const id = await queue(1, 'ask ChatGPT,Gemini QUESTION_' + marker)
    const wait = check => t.waitFor(() => {
      const turn = store.read(id)
      assert.ok(check(turn))
      return turn
    }, { timeout: 15000, interval: 100 })
    await wait(turn => server.submissions.length === 2 && turn.replies.some(r => r.service === 'ChatGPT'))
    await send(page, '/cho now 1')
    const frozen = await wait(turn => turn.output?.status === 'done')
    assert.equal(frozen.output.trigger, 'manual')
    assert.deepEqual(frozen.output.selected, [frozen.replies.find(r => r.service === 'ChatGPT').id])
    const final = await wait(turn => turn.replies.length === 2)
    assert.ok(final.replies.find(r => r.service === 'Gemini').body.includes(late))
    assert.deepEqual(final.output, frozen.output)
    assert.equal(events('chorus').length, 1)
    assert.deepEqual(events('material-ChatGPT').map(e => e.markers), [[fast]])
    assert.deepEqual(events('material-Gemini'), [])
    assert.equal(server.submissions.length, 2)
  })
})

test('DSH Web excludes a verification-blocked provider and summarizes the other reply', async t => {
  await withReplay(t, async ({ page, server, events, submit, marker }) => {
    const source = 'SOURCEA_' + marker
    server.scenarios.set('ChatGPT', { marker: source })
    server.scenarios.set('Claude', { mode: 'blocked' })
    const turn = await submit(1, 'ask ChatGPT,Claude QUESTION_' + marker)
    assert.equal(turn.output.trigger, 'exhausted')
    assert.deepEqual(server.submissions.map(s => s.service), ['ChatGPT'])
    assert.deepEqual(turn.output.missing, [{ service: 'Claude', reason: 'needs-user' }])
    assert.deepEqual(turn.replies.map(r => r.service), ['ChatGPT'])
    assert.deepEqual(turn.output.selected, [turn.replies[0].id])
    assert.equal(events('chorus').length, 1)
    assert.deepEqual(events('material-ChatGPT').map(e => e.markers), [[source]])
    assert.deepEqual(events('material-Claude'), [])
    await send(page, '/cho show 1')
    await page.getByText('SUMMARY_' + marker).first().waitFor()
    await page.getByText('未纳入 Claude needs-user').first().waitFor()
  })
})
