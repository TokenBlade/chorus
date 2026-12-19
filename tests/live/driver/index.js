// Test-only dependency injection. DSH owns provider resolution and credentials.
// This smoke adapter accepts one fixed direct question, no session or tools.
import { pathToFileURL } from 'node:url'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const inject = ['llm']
export async function apply(ctx) {
  const { campaign, Ledger, output } = await import(pathToFileURL(process.env.CHORUS_LEDGER_MODULE))
  const model = 'deepseek-flash'
  const question = '请用一句话说明什么是数据库索引，单次回答不超过50字。'
  ctx.provide('chorusServices', {
    allowed: [],
    driver: {
      model,
      async generate(input) {
        if (input.kind !== 'direct' || input.question !== question || input.materials.length ||
          input.history.length || process.env.CHORUS_SMOKE !== 'once') throw Error('Out of scope')
        const ledger = new Ledger(process.env.CHORUS_LEDGER)
        const started = Date.now()
        try {
          ledger.reserve(campaign)
          let text = '', usage, finished = false
          const stream = ctx.llm.stream({
            provider: 'deepseek-official', model, reasoningEffort: 'off', maxTokens: output,
            signal: AbortSignal.timeout(45000), purpose: 'chorus',
            messages: [{ role: 'user', content: [{ type: 'text', text: question }] }]
          })
          for await (const chunk of stream) {
            if (chunk.type === 'block-end' && chunk.block.type === 'text') text += chunk.block.text
            if (chunk.type === 'usage') usage = chunk.usage
            if (chunk.type === 'finish') {
              finished = chunk.reason.kind === 'stop'
              if (!finished) {
                const code = String(chunk.reason.failure?.code ?? '').toUpperCase()
                const safe = ['TIMEOUT', 'RATE_LIMIT', 'AUTHENTICATION', 'NETWORK', 'ABORTED']
                writeFileSync(join(process.env.HOME, 'failure'), safe.includes(code) ? code : 'UNFINISHED')
              }
            }
          }
          if (!finished || !text.trim() || !ledger.settle(campaign, usage)) throw Error('Uncertain result')
          writeFileSync(join(process.env.HOME, 'receipt.json'), JSON.stringify({
            model, ms: Date.now() - started, input: usage.totalTokens - usage.outputTokens,
            output: usage.outputTokens, characters: [...text].length, overLimit: [...text].length > 50
          }), { flag: 'wx', mode: 0o600 })
          return text
        } finally { ledger.close() }
      }
    }
  })
  console.log('CHORUS_SMOKE_READY')
}
