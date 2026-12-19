import { sites, prompts } from '../../packages/browser/src/acceptance.ts'

const enabled = process.env.CHORUS_LIVE_PROVIDERS === '1'
const selected = (process.env.CHORUS_TARGETS ?? '').split(',').map(name => name.trim())
const valid = selected.every(site => sites.includes(site)) && new Set(selected).size === selected.length
const limit = Number(process.env.CHORUS_MAX_CALLS)
const planned = enabled && valid && limit === selected.length * prompts.length
console.log(JSON.stringify({
  targets: planned ? selected : [], prompts, plannedSubmissions: planned ? limit : 0,
  authorizedPerSite: 0, actualSubmissions: 0, deepseekCny: 0
}, null, 2))
for (const site of sites) {
  // No site-specific automation grants have been verified. Do not instantiate
  // a browser, infer consent from login or substitute API/fixture results.
  console.error(site, 'BLOCKED', '未核实账号级自动化许可，未启用站点连接器')
}
if (!planned) console.error('需要明确启用、白名单和每站五次的总上限')
process.exitCode = 2
