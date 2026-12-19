import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

test('offline install, uninstall and reinstall touch only the disposable DSH profile', () => {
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
    for (let i = 0; i < 2; i++) {
      plugin('add', join(root, 'package'), '--offline', '--ignore-scripts')
      assert.ok(installed())
      plugin('remove', name)
      assert.ok(!installed())
      assert.equal(readFileSync(sentinel, 'utf8'), 'unchanged')
    }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }) }
})
