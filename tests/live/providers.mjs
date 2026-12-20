import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { sites, prompts, runFive } from '../../packages/browser/src/acceptance.ts'
import { SQLiteStore } from '../../packages/core/src/index.ts'
import { registered, openRegistered } from '../../packages/browser/src/profile.ts'

const enabled = process.env.CHORUS_LIVE_PROVIDERS === '1'
const selected = (process.env.CHORUS_TARGETS ?? '').split(',').map(name => name.trim())
const valid = selected.every(site => sites.includes(site)) && new Set(selected).size === selected.length
const limit = Number(process.env.CHORUS_MAX_CALLS)
const planned = enabled && valid && limit === selected.length * prompts.length
const eligible = planned && selected.every(registered)
console.log(JSON.stringify({
  targets: planned ? selected : [], prompts, plannedSubmissions: planned ? limit : 0,
  authorizedPerSite: eligible ? prompts.length : 0, actualSubmissions: eligible ? undefined : 0, deepseekCny: 0
}, null, 2))

let stage = '本地存储'
async function run() {
  const root = join(homedir(), 'Library', 'Application Support', 'ChorusV2-Acceptance', 'm4')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const grants = []
  const file = join(root, selected.toSorted().join('-') + '.sqlite')
  // A repeated command must not repeat a partially sent five-question run.
  let store
  try {
    stage = '已存在记录，禁止重复运行'
    if (existsSync(file)) throw Error('Existing run')
    for (const site of selected) {
      stage = site + ' 站点配置或账号核验'
      const grant = await openRegistered(site, root)
      grants.push(grant)
      if (grant.site !== site) throw Error('Registration mismatch')
    }
    // Recheck atomically after opening profiles in case of concurrent runs.
    stage = '本地存储或并发运行'
    closeSync(openSync(file, 'wx', 0o600))
    store = new SQLiteStore(file)
    stage = '实测执行或归档'
    const rounds = await runFive(grants, store, limit)
    for (const [index, turn] of rounds.entries()) {
      for (const service of selected) {
        const attempts = turn.attempts.filter(a => a.service === service)
        const last = attempts.at(-1)
        const reply = turn.replies.find(r => r.service === service && r.quality === 'complete')
        console.log(JSON.stringify({ service, round: index + 1, received: last?.received,
          generated: last?.generated, collected: last?.collected, attempts: attempts.length,
          complete: !!reply, overLimit: !!reply && [...reply.body].length > (index ? 1000 : 50),
          firstTry: attempts.length === 1 && !!reply, reason: last?.reason }))
      }
    }
    console.error('须逐份人工核对并单独验收并发组合，自动记录不代表通过')
    return rounds.length === prompts.length && selected.every(service =>
      rounds.filter(t => t.replies.some(r => r.service === service && r.quality === 'complete')).length >= 4)
  } finally {
    store?.close()
    await Promise.allSettled(grants.map(g => g.close()))
  }
}
if (!eligible) {
  process.exitCode = 2
  if (!planned) console.error('需要明确启用、白名单和每站五次的总上限')
  for (const site of planned ? selected : sites)
    if (!registered(site)) console.error(site, 'BLOCKED', '未核实账号级自动化许可，未启用站点连接器')
} else {
  try { process.exitCode = await run() ? 0 : 1 } catch {
    process.exitCode = 2
    console.error('BLOCKED', stage, '请核对后再处理，不得盲目续发')
  }
}
