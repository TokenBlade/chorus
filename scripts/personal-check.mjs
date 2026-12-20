import { checkHome, openPersonalChrome } from '../packages/browser/src/personal.ts'
import { sites } from '../packages/browser/src/acceptance.ts'

console.log('检查原 Chorus 专用配置中三站的首页控件。提交 0 次，DeepSeek 0 元。')
let context
try {
  context = await openPersonalChrome()
  const result = await Promise.all(sites.map(site => checkHome(context, site)))
  console.table(result)
  if (!result.every(r => r.ready)) process.exitCode = 2
} catch (error) {
  console.error(['profile-in-use', 'missing-dedicated-profile'].includes(error.message)
    ? error.message : 'Chrome 启动或页面检查失败')
  process.exitCode = 2
} finally { await context?.close() }
