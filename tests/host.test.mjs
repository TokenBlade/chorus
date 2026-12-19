import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { withHost, send, openWeb, selectChorus } from './host.mjs'

test('packed plugin registers an independent visible conversation and restores its receipt', async () => {
  await withHost(async ({ context, url }) => {
    const page = await openWeb(context, url)
    await send(page, '/chorus')
    const title = await selectChorus(page)
    const question = 'Index-' + randomUUID()
    await send(page, '/choruscheck ' + question)
    const receipt = 'Received ' + question
    await page.getByText(receipt, { exact: true }).waitFor()
    assert.equal(await page.getByText(receipt, { exact: true }).count(), 1)
    await page.screenshot({ path: 'evidence/host.png' })
    await page.close()
    const reopened = await openWeb(context, url, false)
    await selectChorus(reopened, title)
    await reopened.getByText(receipt, { exact: true }).waitFor()
  })
})

test('the work entry refuses questions and the receipt command never echoes work input', async t => {
  const { apply } = await import('../dist/dsh-plugin/src/index.js')
  const handlers = new Map()
  const { mkdtempSync, rmSync } = await import('node:fs')
  const previous = process.env.DSH_HOME
  const dir = mkdtempSync((await import('node:os')).tmpdir() + '/chorus-command-')
  process.env.DSH_HOME = dir
  let close
  apply({ on: (_, fn) => { close = fn }, get: () => undefined, commands: { register: cmd => handlers.set(cmd.name, cmd.handler) } })
  if (previous === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previous
  t.after(() => { close(); rmSync(dir, { recursive: true, force: true }) })
  for (const name of ['chorus', 'choruscheck', 'cho']) {
    const result = await handlers.get(name)({ agent: { session: { id: 'work' } }, rawInput: 'secret' })
    assert.equal(result.kind, 'error')
    assert.ok(!result.text.includes('secret'))
  }
})
