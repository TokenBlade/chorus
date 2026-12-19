import { globSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const files = globSync(['packages/**/*.test.{ts,js,mjs}', 'tests/**/*.test.{ts,js,mjs}'], {
  exclude: ['**/dist/**', '**/node_modules/**']
})
if (!files.length) throw new Error('No tests discovered')
process.exitCode = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' }).status ?? 1
