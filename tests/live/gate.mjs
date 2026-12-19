import { Ledger, campaign, hold } from './ledger.mjs'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function markDispatch(path, directory) {
  const db = new Ledger(path)
  try {
    if (db.pending(campaign) !== hold) throw Error('Missing reservation')
  } finally { db.close() }
  writeFileSync(join(directory, 'dispatched'), '1', { mode: 0o600, flag: 'wx' })
}

// Installed only in the one-use DSH test child. Never inspect HTTP headers.
// All other fetches (including redirects, model fallback and retries) fail.
export function singleRequest(fetchImpl, onDispatch) {
  let used = false
  return async (url, options) => {
    const fail = () => { throw Error('Outside smoke allowance') }
    if (used || url !== 'https://api.deepseek.com/anthropic/v1/messages' ||
        options?.method !== 'POST' || options.redirect !== 'error' ||
        typeof options.body !== 'string' || options.body.length > 4096) return fail()
    const body = JSON.parse(options.body)
    if (Object.keys(body).sort().join(',') !== 'max_tokens,messages,model,stream,thinking' ||
        body.stream !== true || Object.keys(body.thinking ?? {}).join() !== 'type') return fail()
    if (body.model !== 'deepseek-flash' || body.max_tokens !== 512 ||
        body.thinking?.type !== 'disabled' || body.tools?.length || body.system ||
        !Array.isArray(body.messages) || body.messages.length !== 1 ||
        body.messages[0]?.role !== 'user') return fail()
    const content = body.messages[0].content
    if (!Array.isArray(content) || content.length !== 1 || content[0].type !== 'text' ||
        content[0].text !== '请用一句话说明什么是数据库索引，单次回答不超过50字。') return fail()
    if (Object.keys(body.messages[0]).sort().join() !== 'content,role' ||
        Object.keys(content[0]).sort().join() !== 'text,type') return fail()
    used = true
    onDispatch()
    return fetchImpl(url, options)
  }
}
