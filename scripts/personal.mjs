import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { personalProfile, personalPlan } from '../dist/browser/src/personal.js'

process.umask(0o077)
const [targets = '', count] = process.argv.slice(2)
try {
  personalPlan(targets, Number(count))
  personalProfile()
} catch (error) {
  console.error(error.message === 'profile-in-use' ? '原 Chorus 专用 Chrome 正在使用中。请退出该实例后重试。' :
    error.message === 'missing-dedicated-profile' ? '未找到既有的受保护专用配置。请先运行 scripts/v2-live-setup.command 登录。' :
    '用法 npm run personal -- ChatGPT,Claude,Gemini 15（选择站点和本次会话发送上限，最多 30 次）')
  process.exit(2)
}

const root = join(homedir(), 'Library', 'Application Support', 'ChorusV2-Acceptance', 'personal')
const cwd = join(root, 'empty')
const dsh = join(root, 'dsh')
for (const dir of [cwd, dsh]) mkdirSync(dir, { recursive: true, mode: 0o700 })
const env = {
  HOME: homedir(), PATH: process.env.PATH, TMPDIR: process.env.TMPDIR,
  DSH_HOME: dsh, LANG: 'en_US.UTF-8', DSH_TELEMETRY_DISABLED: '1'
}
const local = path => fileURLToPath(new URL(path, import.meta.url))
console.log('个人原型，仅按 /cho 指令访问', targets, '本次最多尝试发送', count, '次。无 API 调用。')
for (const plugin of [local('../packages/dsh-plugin'), local('./personal-plugin')]) {
  execFileSync('dsh', ['plugin', '--profile', 'web', 'add', plugin, '--offline', '--ignore-scripts'],
    { cwd, env, timeout: 30000, stdio: 'inherit' })
}
console.log('在日常浏览器打开下方 DSH 本机链接，使用 /chorus 创建独立会话。')
console.log('在新会话用 /cho record ' + targets + ' 问题。/cho show 1 查看进度，/cho read 1 ' + targets.split(',')[0] + ' 查看原答。')
console.log('官网执行窗口专用。退出前保存草稿，Ctrl+C 会关闭该窗口，登录配置保留。')
const child = spawn('dsh', ['web', '--no-open', '--host', '127.0.0.1', '--port', '0'], {
  cwd, detached: true, stdio: 'inherit', env: {
    ...env, CHORUS_PERSONAL_MODULE: local('../dist/browser/src/personal.js'),
    CHORUS_PERSONAL_TARGETS: targets, CHORUS_PERSONAL_LIMIT: count
  }
})
// Forward the terminal interrupt exactly once. Playwright treats a second
// interrupt as a forced shutdown of the browser.
let stopping = false
function stop() {
  if (stopping) return
  stopping = true
  child.kill('SIGINT')
}
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, stop)
child.on('exit', code => { process.exitCode = code ?? 0 })
