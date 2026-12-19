// No network in the billing rehearsal. Feed the native DSH parser a
// synthetic Messages stream using the same allowlist as the single live call.
import { singleRequest, markDispatch } from './gate.mjs'

const unsupported = () => { throw Error('Unsupported mode') }
if (process.env.CHORUS_SMOKE !== 'once') unsupported()
globalThis.fetch = singleRequest(async () => {
  const events = [
    { type: 'message_start', message: { id: 'fixture', model: 'deepseek-flash', role: 'assistant',
      usage: { input_tokens: 30, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '合成索引回答' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
    { type: 'message_stop' }
  ]
  return new Response(events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''),
    { headers: { 'content-type': 'text/event-stream' } })
}, () => markDispatch(process.env.CHORUS_LEDGER, process.env.HOME))
