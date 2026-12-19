import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

interface Session {
  id: string
}
interface Host {
  agents: {
    create(options: { sessionId: string, meta: { cwd: string }, seed: {
      type: string, seq: number, time: number, data: { turn: number, reason?: { kind: string } }
    }[] }): Promise<{ agent: { session: Session } }>
  }
  sessionTitle: { rename(session: Session, title: string): void }
  commands: {
    register(command: {
      name: string, description: string, recordInput: false, input?: { hint: string },
      handler(invocation: { agent: { session: Session }, rawInput: string }):
        Promise<{ kind: 'success' | 'error', text: string }>
    }): void
  }
}

export const inject = ['commands', 'agents', 'sessionTitle']

export function apply(ctx: Host) {
  const sessions = new Set<string>()
  ctx.commands.register({
    name: 'chorus', description: 'Open Chorus', recordInput: false,
    async handler({ rawInput }) {
      if (rawInput.trim()) return { kind: 'error', text: 'Use /chorus without arguments' }
      const cwd = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'chorus-v2', 'empty')
      mkdirSync(cwd, { recursive: true, mode: 0o700 })
      const sessionId = 'session-' + randomUUID()
      const { agent } = await ctx.agents.create({ sessionId, meta: { cwd }, seed: [
        { type: 'turn/start', seq: 0, time: Date.now(), data: { turn: 1 } },
        { type: 'turn/end', seq: 1, time: Date.now(), data: { turn: 1, reason: { kind: 'completed' } } }
      ] })
      const title = 'Chorus ' + sessionId.slice(8, 16)
      ctx.sessionTitle.rename(agent.session, title)
      sessions.add(sessionId)
      return { kind: 'success', text: 'Open ' + title + ' under Ungrouped' }
    }
  })
  ctx.commands.register({
    name: 'choruscheck', description: 'Check Chorus receipt', recordInput: false,
    input: { hint: 'Question' },
    async handler({ agent, rawInput }) {
      if (!sessions.has(agent.session.id) || !rawInput.trim())
        return { kind: 'error', text: 'Open Chorus and enter a question' }
      return { kind: 'success', text: 'Received ' + rawInput.trim() }
    }
  })
  console.log('CHORUS_PLUGIN_REGISTERED')
}
