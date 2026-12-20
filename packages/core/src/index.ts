import { randomUUID } from 'node:crypto'
import type { Browser, Clock, Driver, Evidence, Operation, Request, Store, Target, Trigger, Turn } from './contracts.ts'
export type * from './contracts.ts'
export { SQLiteStore } from './sqlite.ts'

const wall: Clock = {
  now: Date.now,
  after(ms, fn) {
    const handle = setTimeout(fn, ms)
    return () => clearTimeout(handle)
  }
}

function checked(request: Request, result: Evidence): Evidence {
  const { answer } = result
  if (answer && (answer.thread !== request.thread || answer.service !== request.service ||
      answer.request !== request.request || !answer.message.trim()))
    return { received: 'unknown', generated: 'unknown', collected: 'no', reason: 'identity' }
  if (answer?.quality === 'complete' && answer.body.trim() && result.received === 'yes' &&
      result.generated === 'yes' && result.collected === 'yes') return result
  return { ...result, answer: answer && { ...answer, quality: 'incomplete' },
    collected: result.collected === 'unknown' && !answer ? 'unknown' : 'no',
    reason: result.reason ?? 'incomplete' }
}

// Adapters observe ordinary streaming inside a single operation. Only
// recovery from a failed operation consumes the shared per-target allowance.
function recovery(state: Evidence): Operation | undefined {
  if (state.collected === 'yes' || !state.recoverable) return
  if (state.received === 'unknown') return 'verify'
  if (state.received === 'no') return 'send'
  return state.generated === 'yes' ? 'collect' : 'observe'
}

export interface Job {
  id: string
  // Resolves at freeze + driver settlement, independent of late archival.
  done: Promise<void>
  archived: Promise<void>
}

// One coordinator owns the browser threads for a running profile. Restart
// is read-only for old attempts, including any left pending by a crash.
export class Chorus {
  private readonly queues = new Map<string, Promise<void>>()
  private readonly active = new Map<string, (reason: Trigger) => Promise<void>>()
  private readonly clock: Clock
  private readonly store: Store
  private readonly browser: Browser
  private readonly driver?: Driver

  constructor(options: { store: Store, browser: Browser, driver?: Driver, clock?: Clock }) {
    this.clock = options.clock ?? wall
    this.store = options.store
    this.browser = options.browser
    this.driver = options.driver
  }

  direct(session: string, question: string): Job {
    const turn = this.store.submit(session, question, [], false, this.clock.now() + 180_000)
    const done = this.generate(turn, 'direct')
    return { id: turn.id, done, archived: done }
  }

  query(session: string, question: string, services: string[], auto = true): Job {
    if (!services.length) throw new Error('Select at least one service')
    const deadline = this.clock.now() + 180_000
    const turn = this.store.submit(session, question, services, auto, deadline)
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    let closed = false
    let cancel = () => {}
    const stop = () => {
      closed = true
      this.active.delete(turn.id)
      cancel()
    }
    const freeze = (trigger: Trigger) => {
      if (!closed) {
        stop()
        if (auto || trigger === 'manual') this.generate(turn, trigger).then(resolve, reject)
        else resolve()
      }
      return promise
    }
    this.active.set(turn.id, freeze)
    cancel = this.clock.after(Math.max(0, deadline - this.clock.now()), () => { void freeze('deadline') })
    const tasks = turn.targets.map(target => {
      const previous = this.queues.get(target.thread) ?? Promise.resolve()
      const task = previous.then(() => this.execute(turn, target, () => closed))
      const release = task.then(() => {}, () => {}).finally(() => {
        if (this.queues.get(target.thread) === release) this.queues.delete(target.thread)
      })
      this.queues.set(target.thread, release)
      return task
    })
    const archived = Promise.all(tasks).then(results => {
      void freeze(results.every(Boolean) ? 'complete' : 'exhausted')
    })
    archived.catch(error => { stop(); reject(error) })
    return { id: turn.id, done: promise, archived }
  }

  async now(id: string) {
    const freeze = this.active.get(id)
    if (freeze) return freeze('manual')
    const turn = this.store.read(id)
    if (turn.kind !== 'query') throw new Error('Not a query')
    await this.generate(turn, 'manual')
  }

  private async execute(turn: Turn, target: Target, stopped: () => boolean) {
    let operation: Operation | undefined = 'send'
    let accepted = false
    for (let i = 0; i < 3 && operation && !stopped() && this.clock.now() < turn.deadline; i++) {
      if (this.store.read(turn.id).output) return false
      const request: Request = { ...target, turn: turn.id, question: turn.question,
        operation, attempt: randomUUID(), deadline: turn.deadline }
      const attempt = this.store.start(request, this.clock.now())
      if (attempt.previousRequest) request.previousRequest = attempt.previousRequest
      if (this.clock.now() >= turn.deadline) {
        this.store.finish(attempt, { received: 'unknown', generated: 'unknown',
          collected: 'no', reason: 'deadline' }, this.clock.now())
        return false
      }
      let state: Evidence
      try {
        state = checked(request, await this.browser.execute(Object.freeze(request),
          () => !stopped() && this.clock.now() < turn.deadline && !this.store.read(turn.id).output))
      } catch {
        state = { received: 'unknown', generated: 'unknown', collected: 'unknown',
          recoverable: true, reason: 'disconnected' }
      }
      this.store.finish(attempt, state, this.clock.now())
      if (state.collected === 'yes') return true
      accepted ||= state.received === 'yes'
      operation = recovery(state)
      if (accepted && operation === 'send') break
    }
    return false
  }

  private async generate(turn: Turn, trigger: Trigger | 'direct') {
    const output = this.store.claim(turn.id, trigger, this.clock.now(), this.driver?.model)
    if (!this.driver || output?.status !== 'pending') return
    const history = turn.kind === 'direct' ? this.store.history(turn.session)
      .filter(t => t.ordinal < turn.ordinal && t.output?.status === 'done')
      .map(t => ({ question: t.question, body: t.output!.body! })) : []
    const materials = this.store.read(turn.id).replies.filter(r => output.selected.includes(r.id))
      .map(({ service, body }) => ({ service, body }))
    let body: string | undefined
    try {
      body = await this.driver.generate({ kind: turn.kind === 'direct' ? 'direct' : 'summary',
        question: turn.question, history, materials })
    } catch {
      // A lost response cannot safely authorize a duplicate invocation.
    }
    this.store.settle(turn.id, this.clock.now(), body)
  }
}
