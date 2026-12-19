import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { assess, plannedBrowser, prompts, sites } from '../src/acceptance.ts'

function fixture() {
  const calls = []
  const grant = { site: sites[0], scope: 'submit-followup-extract', loggedIn: true,
    permissionReference: 'fixture-only', browser: { async execute(r) { calls.push(r); throw Error('offline') } } }
  const run = { site: sites[0], session: 'fixture',
    turns: prompts.map(({ question, thread }, i) => ({ question, thread: 't' + thread, turn: 'turn' + i, request: 'req' + i })) }
  const requests = run.turns.map(row => ({ ...row, service: sites[0], operation: 'send', attempt: row.turn, deadline: Date.now() + 10000 }))
  return { grant, run, calls, requests }
}

test('login alone, partial scope, inflated limit and wrong thread cannot enable dispatch', () => {
  const { grant, run, calls } = fixture()
  for (const change of [{ loggedIn: false }, { permissionReference: '' }, { scope: 'read' }, { site: sites[1] }])
    assert.throws(() => plannedBrowser({ ...grant, ...change }, run, 5))
  assert.throws(() => plannedBrowser(grant, run, 6))
  run.turns[1].thread = 'other'
  assert.throws(() => plannedBrowser(grant, run, 5))
  assert.equal(calls.length, 0)
})

test('exact ordered manifest, no duplicate or automatic resend after errors', async () => {
  const { grant, run, calls, requests } = fixture()
  const scoped = plannedBrowser(grant, run, 5)
  for (const change of [{ service: 'Gemini' }, { question: 'extra' }, { deadline: 0 }, { operation: 'verify' }])
    await assert.rejects(scoped.execute({ ...requests[0], ...change }), /authorized/)
  await assert.rejects(scoped.execute(requests[1]), /authorized/)
  assert.equal(calls.length, 0)
  for (const r of requests) {
    await assert.rejects(scoped.execute(r), /offline/)
    await assert.rejects(scoped.execute(r), /authorized/)
  }
  assert.equal(calls.length, 5)
})

test('manual review requires correct attribution, four automatic completions and explicit failures', () => {
  const rows = prompts.map((_, i) => ({ round: i+1, correct: true, complete: true, faithful: true,
    traceable: true, automatic: true, firstTry: true, unauthorized: false, interventions: 0, claimedComplete: true }))
  for (const change of [{ correct: false }, { faithful: false }, { traceable: false }, { complete: false },
    { unauthorized: true }, { automatic: false }, { correct: undefined }])
    assert.throws(() => assess([{ ...rows[0], ...change }, ...rows.slice(1)]))
  const failure = { claimedComplete: false, complete: false, firstTry: false, interventions: 1, reason: 'timeout' }
  Object.assign(rows[0], failure)
  assert.deepEqual(assess(rows), { status: 'PASS', complete: 4, firstTry: 4, interventions: 1, total: 5 })
  Object.assign(rows[1], failure)
  assert.equal(assess(rows).status, 'FAIL')
})

test('live command blocks all sites even with switches, without approved connectors', () => {
  for (const env of [{}, { CHORUS_LIVE_PROVIDERS: '1', CHORUS_TARGETS: sites.join(','), CHORUS_MAX_CALLS: '15' }]) {
    const result = spawnSync(process.execPath, ['tests/live/providers.mjs'], { env, encoding: 'utf8' })
    assert.equal(result.status, 2)
    assert.equal(JSON.parse(result.stdout).actualSubmissions, 0)
    for (const site of sites) assert.ok(result.stderr.includes(site + ' BLOCKED'))
  }
})
