import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { SQLiteStore } from '../packages/core/src/index.ts'
import { site } from '../packages/browser/test/site.mjs'
import { withHost, openWeb, send, selectChorus } from './host.mjs'

async function until(check, label, timeout = 10000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (check()) return
    await delay(100)
  }
  assert.fail('Timed out waiting for ' + label)
}

function history(directory) {
  const root = join(directory, 'dsh', 'chorus-v2')
  const bindings = new DatabaseSync(join(root, 'host.sqlite'), { readOnly: true })
  const store = new SQLiteStore(join(root, 'records.sqlite'))
  try {
    return store.history(bindings.prepare('SELECT chorus FROM bindings').get().chorus)
  } finally {
    store.close()
    bindings.close()
  }
}

for (let iteration = 1; iteration <= 3; iteration++) {
  test('DSH, Chrome, isolation and durable recovery ' + iteration, { timeout: 110000 }, async t => {
    const server = await site()
    t.after(() => server.close())
    const marker = randomBytes(6).toString('hex')
    const workMarker = 'WORK_' + marker
    const question = 'QUESTION_' + marker
    const summary = 'SUMMARY_' + marker
    const a = 'SOURCEA_' + marker, b = 'SOURCEB_' + marker
    server.scenarios.set('A', { marker: a })
    server.scenarios.set('B', { marker: b, ms: 30000 })
    let title, frozen

    async function restart({ context, url, directory }) {
      const page = await openWeb(context, url, false)
      await selectChorus(page, title)
      const turns = history(directory)
      assert.deepEqual(turns, frozen)
      await send(page, '/cho history')
      await page.getByText(/#4 暂无可汇总回答/).first().waitFor()
      await send(page, '/cho sources 1')
      await page.getByText(new RegExp(frozen[0].output.selected[0])).first().waitFor()
      await send(page, '/cho read 1 B')
      await page.getByText(new RegExp(b)).first().waitFor()
      await page.screenshot({ path: 'evidence/restart-' + iteration + '.png' })
      assert.deepEqual(history(directory), frozen)
      assert.equal(server.submissions.length, 5)
    }

    await withHost(async ({ context, url, directory }) => {
      const file = join(directory, 'events.jsonl')
      const events = name => !existsSync(file) ? [] : readFileSync(file, 'utf8').trim().split('\n')
        .filter(Boolean).map(line => JSON.parse(line)).filter(x => x.event === name)
      const turns = () => history(directory)
      const work = await openWeb(context, url)
      await send(work, '/localwork ' + workMarker)
      await until(() => events('work-model').length === 1, 'work model')
      await send(work, '/chorus')
      const page = await openWeb(context, url, false)
      title = await selectChorus(page)
      await send(page, '/cho ask A,B ' + question)
      await until(() => server.submissions.length === 2, 'A and B')
      const started = server.submissions.find(x => x.service === 'B').at
      assert.ok(!await work.getByText('First task finished').isVisible())
      await until(() => turns()[0]?.replies.some(r => r.service === 'A'), 'A')
      await send(page, '/cho now 1')
      await page.getByText('Requested #1', { exact: true }).first().waitFor()
      await send(page, '/cho now 1')
      await page.getByText('Requested #1', { exact: true }).nth(1).waitFor()
      await send(page, '/cho show 1')
      await page.getByText(/#1 pending/).first().waitFor()
      await send(page, '/fixture race')
      await until(() => events('fixture-race').length === 1, 'deadline callback replay')
      await until(() => turns()[0].output?.status === 'done', 'summary')
      const first = turns()[0]
      assert.deepEqual(first.output.selected, [first.replies[0].id])
      assert.equal(first.output.trigger, 'manual')
      assert.deepEqual(first.output.missing, [{ service: 'B', reason: 'pending' }])
      assert.deepEqual(events('chorus').map(x => x.markers), [[question, a]])
      await send(page, '/cho show 1')
      await page.getByText(new RegExp(summary)).first().waitFor()
      await page.getByText(/未纳入 B pending/).first().waitFor()
      await page.screenshot({ path: 'evidence/early-' + iteration + '.png' })

      await work.getByText('First task finished').first().waitFor({ timeout: 15000 })
      await send(work, 'SECOND_' + marker)
      await work.getByText('Second task finished').first().waitFor()
      const elapsed = Date.now() - started
      assert.ok(elapsed < 30000)
      assert.equal(turns()[0].replies.length, 1)
      assert.ok(events('work-log').some(x => x.markers.includes(workMarker)))
      for (const name of ['work-log', 'work-model']) {
        const seen = events(name).flatMap(e => e.markers)
        assert.ok(seen.includes(workMarker) && seen.includes('SECOND_' + marker))
        assert.ok(seen.every(s => s === workMarker || s === 'SECOND_' + marker))
      }
      await send(page, '/cho share 1 answer')
      await work.getByText('Selection received').first().waitFor()
      for (const name of ['work-log', 'work-model']) {
        const imported = events(name).flatMap(e => e.markers).filter(s => !/^(WORK|SECOND)_/.test(s))
        assert.deepEqual([...new Set(imported)], [summary])
      }
      assert.equal(events('work-model').length, 3)
      await send(page, '/cho direct EXPLAIN_' + marker)
      await until(() => turns()[1]?.output?.status === 'done', 'direct')
      assert.equal(server.submissions.length, 2)
      assert.equal(turns()[1].output.body, 'DIRECT_' + marker)
      assert.deepEqual(events('chorus')[1].markers, ['EXPLAIN_' + marker, question, summary])

      await until(() => turns()[0].replies.length === 2, 'late B', 35000)
      assert.ok(Date.now() - started >= 30000)
      assert.deepEqual(turns()[0].output, first.output)
      assert.equal(turns()[0].replies[1].service, 'B')
      assert.equal(events('chorus').length, 2)
      await send(page, '/fixture off')
      await until(() => events('fixture-off').length === 1, 'disabled driver')
      server.scenarios.set('B', { marker: b })
      await send(page, '/cho ask B ' + question)
      await until(() => turns()[2]?.output?.status === 'disabled', 'disabled archive')
      assert.equal(turns()[2].replies[0].service, 'B')
      assert.deepEqual(server.submissions.map(x => x.service).sort(), ['A','B','B'])
      await send(page, '/fixture on')
      await until(() => events('fixture-on').length === 1, 'enabled driver')
      for (const service of ['A', 'B']) server.scenarios.set(service, { mode: 'semantic' })
      await send(page, '/cho ask A,B ' + question)
      await until(() => turns()[3]?.output?.status === 'empty', 'empty synthesis')
      assert.equal(turns()[3].output.body, undefined)
      assert.equal(events('chorus').length, 2)
      assert.equal(server.actions.length, 0)
      assert.equal(server.submissions.length, 5)
      frozen = turns()
      assert.ok(!JSON.stringify(frozen).includes(workMarker))
      assert.ok(!JSON.stringify(server.submissions).includes(workMarker))
      assert.ok(!events('chorus').some(x => x.markers.includes(workMarker)))
      console.log('PASS work finished in', elapsed, 'ms, B archived after 30s, driver 1 summary + 1 direct')
    }, { origin: server.origin, marker, restart })
  })
}
