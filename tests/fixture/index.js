// Installed only by the E2E tests in a disposable DSH. No account configuration.
import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

export const inject = ['commands', 'llm']
export async function apply(ctx) {
  const engine = await import(pathToFileURL(process.env.TEST_BROWSER_MODULE))
  const origins = process.env.TEST_ORIGINS && JSON.parse(process.env.TEST_ORIGINS)
  const browser = origins
    ? await engine.openReplay(origins, join(process.env.HOME, 'replay-chrome'))
    : await engine.LocalChrome.open(process.env.TEST_SITE)
  ctx.on('dispose', () => browser.close())
  const provider = 'chorus-local'
  const info = { provider, id: 'mock', name: 'Local model' }
  const trace = (event, data) => {
    // An escaped newline ends with a word character, hiding markers at paragraph starts.
    const text = JSON.stringify(data).replaceAll('\\n', ' ')
    const markers = text.match(/\b(?:WORK|SECOND|QUESTION|SOURCE[ABC]|SUMMARY|DIRECT|EXPLAIN)_[a-f0-9]{12}\b/g) ?? []
    appendFileSync(join(process.env.HOME, 'events.jsonl'),
      JSON.stringify({ event, markers, at: Date.now() }) + '\n')
  }
  let work
  let enabled = true
  let timer
  const gate = Promise.withResolvers()
  ctx.on('session/event', (session, event) => {
    if (work === session.id) trace('work-log', event)
  }, { global: true })
  ctx.llm.registerAdapter([provider], {
    providerInfo: () => ({ id: provider, name: 'Local' }),
    providerRetryPolicy: () => undefined,
    imageRequestPricing: () => undefined,
    async listModels() { return [info] },
    async resolveModel() { return info },
    async prepareCall() { return { model: info, stream: this.stream } },
    async *stream(options) {
      trace(options.purpose ?? 'work-model', options)
      const id = process.env.TEST_MARKER
      let text = 'Work completed'
      if (options.purpose === 'chorus') {
        const input = JSON.parse(options.messages[0].content[0].text)
        if (options.tools?.length || options.sessionId || options.messages.length !== 1) throw Error('Isolation failure')
        text = (input.kind === 'summary' ? 'SUMMARY_' : 'DIRECT_') + id
        if (input.kind === 'summary') {
          if (origins) {
            for (const { service, body } of input.materials) trace('material-' + service, body)
          } else await gate.promise
        }
      } else if (options.purpose) {
        text = 'Local work'
      } else {
        const input = JSON.stringify(options.messages)
        if (input.includes('SUMMARY_')) text = 'Selection received'
        else if (input.includes('SECOND_')) text = 'Second task finished'
        else {
          await delay(10000)
          text = 'First task finished'
        }
      }
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  })
  ctx.provide('chorusServices', {
    browser, allowed: origins ? Object.keys(origins) : ['A', 'B'], localModel: () => enabled,
    clock: {
      now: Date.now,
      after(ms, fn) {
        // Replay a callback already dequeued just as cancellation occurred.
        timer = fn
        const handle = setTimeout(fn, ms)
        return () => clearTimeout(handle)
      }
    }
  })
  ctx.commands.register({
    name: 'localwork', description: 'Run local model', recordInput: false, input: { hint: 'test' },
    handler({ agent, rawInput }) {
      work = agent.session.id
      agent.model.select({ provider, model: 'mock' })
      agent.followup({ id: randomUUID(), role: 'user', source: { kind: 'user' },
        content: [{ type: 'text', text: rawInput.trim() }] })
      return { kind: 'success', text: 'Submitted' }
    }
  })
  ctx.commands.register({
    name: 'fixture', description: 'Local scenario', recordInput: false, input: { hint: 'test' },
    handler({ rawInput }) {
      const action = rawInput.trim()
      if (action === 'race') {
        timer()
        gate.resolve()
      }
      else enabled = action === 'on'
      trace('fixture-' + action, {})
      return { kind: 'success', text: 'Applied ' + action }
    }
  })
  console.log('CHORUS_FIXTURE_READY')
}
