import { runInstalled, send, openWeb, selectChorus } from './host.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

test('offline install, uninstall and reinstall touch only the disposable DSH profile', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chorus-install-'))
  const options = {
    cwd: root, timeout: 30000,
    env: { PATH: process.env.PATH, HOME: root, DSH_HOME: join(root, 'dsh'), TMPDIR: root,
      DSH_TELEMETRY_DISABLED: '1', npm_config_offline: 'true', npm_config_ignore_scripts: 'true' }
  }
  const plugin = (...args) => execFileSync('dsh', ['plugin', '--profile', 'web', ...args], options)
  const name = 'dsh-plugin-chorus'
  const installed = () => Object.hasOwn(JSON.parse(readFileSync(join(root, 'dsh/profiles/web/package.json'))).dependencies ?? {}, name)
  try {
    const sentinel = join(root, 'v1-test.db')
    writeFileSync(sentinel, 'unchanged')
    execFileSync('tar', ['-xf', resolve('dist/dsh-plugin-chorus-2.0.0-dev.tgz')], options)
    let title
    for (let i = 0; i < 2; i++) {
      plugin('add', join(root, 'package'), '--offline', '--ignore-scripts')
      assert.ok(installed())
      await runInstalled(root, async ({ context, url }) => {
        const page = await openWeb(context, url, i === 0)
        if (!i) await send(page, '/chorus')
        title = await selectChorus(page, title)
        if (i) await page.getByText('Received 索引', { exact: true }).waitFor()
        const question = i ? '重装核对' : '索引'
        await send(page, '/choruscheck ' + question)
        const receipt = page.getByText('Received ' + question, { exact: true })
        await receipt.waitFor()
        assert.equal(await receipt.count(), 1)
      })
      plugin('remove', name)
      assert.ok(!installed())
      assert.equal(readFileSync(sentinel, 'utf8'), 'unchanged')
    }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }) }
})

test('a failed title checkpoint warns without creating a replacement session', async t => {
  const { apply } = await import('../dist/dsh-plugin/src/index.js')
  const dir = mkdtempSync(join(tmpdir(), 'chorus-title-'))
  const previous = process.env.DSH_HOME
  let open, close, renamed, writes = 0, creates = 0
  const session = { id: 'isolated' }
  process.env.DSH_HOME = dir
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    close?.()
    rmSync(dir, { recursive: true, force: true })
  })
  apply({
    on: (_, dispose) => { close = dispose }, get: () => undefined,
    commands: { register(cmd) { if (cmd.name === 'chorus') open = cmd.handler } },
    agents: { async create() { creates++; return { agent: { session } } } },
    sessionTitle: { rename(_, title) { renamed = title } },
    sessionProjectionCache: { async write(target) {
      writes++
      if (target !== session || !renamed) return
      throw Error('sensitive diagnostic')
    } }
  })
  const result = await open({ agent: { session: { id: 'work' } }, rawInput: '' })
  assert.equal(creates, 1)
  assert.equal(writes, 1)
  assert.equal(result.kind, 'error')
  assert.match(result.text, /^Chorus [0-9a-f]{8} 已创建，标题保存未确认/)
  assert.doesNotMatch(result.text, /sensitive/)
})
