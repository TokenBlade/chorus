import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { build } from 'esbuild'

await build({
  entryPoints: ['packages/dsh-plugin/src/index.ts'],
  bundle: true, platform: 'node', target: 'node24', format: 'esm',
  outfile: 'packages/dsh-plugin/dist/index.js'
})
execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', resolve('dist')], {
  cwd: 'packages/dsh-plugin', stdio: 'inherit'
})
