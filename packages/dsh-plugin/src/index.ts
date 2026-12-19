import { localDriver, type Runtime } from './driver.ts'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Conversations, userMessage, type Services } from './session.ts'

interface Session { id: string }
interface Host {
  agents: {
    create(options: { sessionId: string, meta: { cwd: string }, seed: {
      type: string, seq: number, time: number, data: { turn: number, reason?: { kind: string } }
    }[] }): Promise<{ agent: { session: Session } }>
    get(id: string): { followup(message: ReturnType<typeof userMessage>): void } | undefined
  }
  sessionProjectionCache: { write(session: Session): Promise<void> }
  sessionTitle: { rename(session: Session, title: string): void }
  llm: Runtime
  get(name: 'chorusServices'): (Services & { localModel?: () => boolean }) | undefined
  on(name: 'dispose', fn: () => void): void
  commands: {
    register(command: {
      name: string, description: string, recordInput: false, input?: { hint: string },
      handler(invocation: { agent: { session: Session }, rawInput: string }):
        Promise<{ kind: 'success' | 'error', text: string }>
    }): void
  }
}

export const inject = ['commands', 'agents', 'sessionTitle', 'sessionProjectionCache', 'llm']
const success = (text: string) => ({ kind: 'success' as const, text })
const denied = () => ({ kind: 'error' as const, text: '请核对 Chorus 会话、命令、服务和工作会话状态' })

export function apply(ctx: Host) {
  const root = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'chorus-v2')
  const cwd = join(root, 'empty')
  let state: Conversations | undefined
  function conversations() {
    if (!state) {
      mkdirSync(cwd, { recursive: true, mode: 0o700 })
      const services = ctx.get('chorusServices')
      state = new Conversations(root, services?.localModel
        ? { browser: services.browser, clock: services.clock, allowed: services.allowed,
          driver: localDriver(ctx.llm, services.localModel) }
        : services)
    }
    return state
  }
  ctx.on('dispose', () => state?.close())
  ctx.commands.register({
    name: 'chorus', description: 'Open Chorus', recordInput: false,
    async handler({ agent: work, rawInput }) {
      if (rawInput.trim()) return denied()
      const sessions = conversations()
      if (sessions.lookup(work.session.id)) return denied()
      const { agent } = await ctx.agents.create({ sessionId: 'session-' + randomUUID(), meta: { cwd }, seed: [
        { type: 'turn/start', seq: 0, time: Date.now(), data: { turn: 1 } },
        { type: 'turn/end', seq: 1, time: Date.now(), data: { turn: 1, reason: { kind: 'completed' } } }
      ] })
      const id = sessions.bind(agent.session.id, work.session.id)
      const title = 'Chorus ' + id.slice(0, 8)
      ctx.sessionTitle.rename(agent.session, title)
      // The creation checkpoint precedes the rename. A shutdown before
      // DSH's next periodic write can otherwise leave an untitled row.
      try {
        await ctx.sessionProjectionCache.write(agent.session)
      } catch {
        return { kind: 'error', text: title + ' 已创建，标题保存未确认。请在未分组中核对，不要重复创建。' }
      }
      return success('Open ' + title + ' under Ungrouped')
    }
  })
  for (const name of ['cho', 'choruscheck']) {
    ctx.commands.register({
      name, recordInput: false, description: name === 'cho' ? 'Chorus conversation' : 'Check Chorus receipt',
      input: { hint: name === 'cho' ? 'ask / record / direct / now / show / read / sources / history / share' : 'Question' },
      async handler({ agent, rawInput }) {
        const input = rawInput.trim()
        try {
          const sessions = conversations()
          const binding = sessions.lookup(agent.session.id)
          if (!binding || !input) return denied()
          if (name === 'choruscheck') return success('Received ' + input)
          return success(sessions.run(binding, input, (work, body) => {
            const target = ctx.agents.get(work)
            if (!target) throw new Error('Reopen the original work conversation')
            target.followup(userMessage(body))
          }))
        } catch {
          return denied()
        }
      }
    })
  }
  console.log('CHORUS_PLUGIN_REGISTERED')
}
