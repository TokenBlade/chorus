import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function apply(ctx) {
  const { CHORUS_PERSONAL_MODULE, CHORUS_PERSONAL_TARGETS, CHORUS_PERSONAL_LIMIT, DSH_HOME } = process.env
  if (!CHORUS_PERSONAL_MODULE || !CHORUS_PERSONAL_TARGETS || !DSH_HOME) return
  const runtime = await import(pathToFileURL(CHORUS_PERSONAL_MODULE))
  const limit = Number(CHORUS_PERSONAL_LIMIT)
  runtime.personalPlan(CHORUS_PERSONAL_TARGETS, limit)
  let context
  try {
    context = await runtime.openPersonalChrome()
    const services = runtime.connectPersonal(context, join(DSH_HOME, 'receipts.sqlite'), CHORUS_PERSONAL_TARGETS, limit)
    ctx.provide('chorusServices', services)
    ctx.on('dispose', async () => {
      try { await context.close() } finally { services.close() }
    })
    console.log('CHORUS_PERSONAL_READY')
  } catch (error) {
    await context?.close()
    throw Error(error.message === 'profile-in-use' ? '请先退出已占用 Chorus 专用配置的 Chrome' : 'Chorus 专用 Chrome 启动失败')
  }
}
