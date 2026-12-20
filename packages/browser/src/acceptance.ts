import type { Browser, Evidence, Request } from '../../core/src/contracts.ts'
import { Chorus, type SQLiteStore } from '../../core/src/index.ts'

export const sites = ['ChatGPT', 'Claude', 'Gemini'] as const
export type Site = typeof sites[number]
export const prompts = [
  { thread: 1, question: '请用一句话说明什么是数据库索引，单次回答不超过50字。' },
  { thread: 1, question: '沿用刚才的解释，举一个索引加快查询的小例子，单次回答不超过1000字。' },
  { thread: 2, question: '请用一段 SQLite 代码和表格解释普通索引与唯一索引的区别，单次回答不超过1000字。' },
  { thread: 3, question: 'SQLite WAL 模式下，长读事务为什么可能导致 WAL 文件增长？如何验证和缓解？单次回答不超过1000字。' },
  { thread: 3, question: '沿用上题，若读事务很短而写入很频繁，如何验证和缓解 WAL 文件增长？单次回答不超过1000字。' }
] as const

// Registration is code-reviewed, not a flag that converts personal login
// into permission. Only a reviewed site adapter may hold a grant.
export interface ApprovedSite {
  site: Site
  scope: 'submit-followup-extract'
  permissionReference: string
  loggedIn: boolean
  browser: Browser
}

export interface Run {
  site: Site
  session: string
  turns: { turn: string, thread: string, request: string, question: string }[]
}

// Bind an immutable five-case manifest before the first external action.
// No automatic submission retries, including after a transport exception.
function checkGrant(grant: ApprovedSite, site: Site, limit: number) {
  if (grant.scope !== 'submit-followup-extract' || !grant.permissionReference.trim() ||
      !grant.loggedIn || !sites.includes(site) || grant.site !== site ||
      typeof grant.browser?.execute !== 'function' || limit !== prompts.length)
    throw new Error('Missing permission, login or five-call plan')
}

export function plannedBrowser(grant: ApprovedSite, run: Run, limit: number): Browser {
  checkGrant(grant, run.site, limit)
  if (!run.session.trim() || run.turns.length !== prompts.length) throw Error('Invalid manifest')
  const { site } = run
  const plan = structuredClone(run.turns)
  const threads = new Map<number, string>()
  for (const [index, item] of plan.entries()) {
    const prompt = prompts[index]!
    if (!item.thread.trim() || !item.turn.trim() || !item.request.trim() || item.question !== prompt.question ||
        (threads.has(prompt.thread) && threads.get(prompt.thread) !== item.thread))
      throw new Error('Invalid turn plan')
    threads.set(prompt.thread, item.thread)
  }
  if (new Set(threads.values()).size !== threads.size || new Set(plan.map(t => t.turn)).size !== limit ||
      new Set(plan.map(t => t.request)).size !== limit) throw new Error('Ambiguous identity')
  return bounded(grant.browser, site, i => plan[i])
}

function bounded(adapter: Browser, site: Site, expected: (i: number) => Run['turns'][number] | undefined): Browser {
  let sent = 0, reads = 0
  let last: Request | undefined
  let busy = false
  return {
    async execute(request: Request, canSend): Promise<Evidence> {
      const sending = request.operation === 'send'
      const item = sending ? expected(sent) : last
      if (busy || !item || request.service !== site ||
          (sending ? sent >= prompts.length || item.question !== prompts[sent]?.question :
            !['verify', 'observe', 'collect'].includes(request.operation) || reads >= 2 ||
            last?.deadline !== request.deadline || last.attempt === request.attempt) ||
          request.thread !== item.thread || request.turn !== item.turn ||
          request.request !== item.request || request.question !== item.question ||
          !request.attempt.trim() || !Number.isFinite(request.deadline) || Date.now() >= request.deadline)
        throw new Error('Not an authorized submission')
      busy = true
      if (sending) {
        sent++
        reads = 0
        last = Object.freeze({ ...request })
      } else reads++
      try {
        return await adapter.execute(Object.freeze({ ...request }), canSend)
      } finally {
        busy = false
      }
    }
  }
}

// In a core-driven run the store assigns IDs only when it durably creates a
// turn. Bind the immutable question plan to that exact record before dispatch.
export async function runFive(grants: ApprovedSite[], store: SQLiteStore, limit: number) {
  const targets = grants.map(g => g.site)
  if (!grants.length || new Set(targets).size !== targets.length || limit !== prompts.length * grants.length)
    throw Error('Invalid campaign')
  const sessions = new Map<number, string>()
  const plan = prompts.map(({ thread, question }) => {
    if (!sessions.has(thread)) sessions.set(thread, store.createSession())
    return { session: sessions.get(thread)!, question }
  })
  const adapters = new Map<string, Browser>()
  const turns: string[] = []
  for (const grant of grants) {
    const { site } = grant
    checkGrant(grant, site, prompts.length)
    adapters.set(site, bounded(grant.browser, site, i => {
      const id = turns[i]
      if (!id || !plan[i]) return
      const turn = store.read(id)
      const target = turn.targets.find(t => t.service === site)
      if (!target || turn.session !== plan[i].session || turn.question !== plan[i].question) return
      return { ...target, turn: id, question: turn.question }
    }))
  }
  const engine = new Chorus({ store, browser: {
    execute: (r, canSend) => adapters.get(r.service)!.execute(r, canSend)
  } })
  for (const { session, question } of plan) {
    const job = engine.query(session, question, targets, false)
    turns.push(job.id)
    await Promise.all([job.done, job.archived])
    const round = store.read(job.id)
    // Do not escalate after a failed smoke test or an uncertain submission.
    // An isolated formatting failure need not prevent an independent new chat.
    const unsafe = targets.some(service => {
      const last = round.attempts.findLast(a => a.service === service)
      return !last || last.received !== 'yes' || ['wrong-thread','identity','needs-user'].includes(last.reason ?? '')
    })
    if (unsafe || (turns.length === 1 &&
        round.replies.filter(r => r.quality === 'complete').length !== targets.length)) break
  }
  return turns.map(id => store.read(id))
}

// Only redacted manual comparisons. No website content or credentials.
export interface Comparison {
  round: number
  correct: boolean
  complete: boolean
  faithful: boolean
  traceable: boolean
  claimedComplete: boolean
  automatic: boolean
  firstTry: boolean
  unauthorized: boolean
  interventions: number
  reason?: string
}

export function assess(rows: Comparison[]) {
  if (rows.length < prompts.length) throw new Error('At least five comparisons required')
  let complete = 0, firstTry = 0, interventions = 0
  for (const [i, row] of rows.entries()) {
    if (row.round !== i + 1 || !Number.isSafeInteger(row.interventions) || row.interventions < 0 ||
        (row.firstTry && (row.interventions !== 0 || !row.automatic || !row.claimedComplete)) ||
        [row.correct, row.complete, row.faithful, row.traceable, row.claimedComplete, row.automatic,
          row.firstTry, row.unauthorized].some(v => typeof v !== 'boolean'))
      throw new Error('Invalid comparison')
    if (row.unauthorized || !row.correct) throw new Error('Unauthorized or misattributed')
    const valid = row.complete && row.faithful && row.traceable
    if (row.claimedComplete && !valid) throw new Error('False completion')
    if (row.claimedComplete && row.automatic) {
      complete++
      if (row.firstTry) firstTry++
    } else if (!row.reason?.trim()) throw new Error('Missing failure reason')
    interventions += row.interventions
  }
  return { status: complete >= 4 ? 'PASS' : 'FAIL', complete, firstTry, interventions, total: rows.length }
}
