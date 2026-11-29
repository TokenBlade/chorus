import type { ProviderWireAdapter } from './types'
import { parseSse } from './sse'
import type { CapturedMessage, RawCapture, WireParseResult } from '../../types/capture'

const PARSER_VERSION = 'chatgpt@1'

type ChatGptMessage = {
  id?: string
  author?: { role?: string }
  recipient?: string
  create_time?: number | null
  content?: { content_type?: string; parts?: unknown[] }
}

type ChatGptPayload = {
  message?: ChatGptMessage | null
  conversation_id?: string
  error?: string | null
}

function match(url: URL, contentType?: string, method?: string): number {
  const host = url.hostname.toLowerCase()
  if (host !== 'chatgpt.com' && host !== 'chat.openai.com' && !host.endsWith('.chatgpt.com')) {
    return 0
  }
  // GET /backend-api/conversation/<id> returns full conversation history JSON.
  // Only a POST to the completion endpoint is a wire capture target; matching
  // history would store whole conversations and report false parse failures.
  if (url.pathname !== '/backend-api/conversation') return 0
  if (method && method.toUpperCase() !== 'POST') return 0
  // /backend-api/f/conversation uses JSON-patch frames that this parser does not
  // understand yet (M4). Do not claim a match and emit guaranteed NO_MESSAGES.
  const type = contentType?.toLowerCase() ?? ''
  if (!type.includes('text/event-stream') && !type.includes('application/json')) return 0
  return 1
}

function extractText(message: ChatGptMessage): string {
  const parts = message.content?.parts
  if (!Array.isArray(parts)) return ''
  return parts.map((part) => (typeof part === 'string' ? part : '')).join('')
}

function toIso(seconds: number | null | undefined): string | undefined {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return undefined
  return new Date(seconds * 1000).toISOString()
}

/**
 * ChatGPT web backend (/backend-api/conversation) SSE.
 *
 * The stream repeats the full assistant message with growing `parts`; keeping
 * the longest text per message id is therefore both correct and order-safe.
 */
export const chatgptAdapter: ProviderWireAdapter = {
  provider: 'chatgpt',
  parserVersion: PARSER_VERSION,

  match(url: URL, contentType?: string, method?: string): number {
    return match(url, contentType, method)
  },

  parse(raw: RawCapture): WireParseResult {
    const body = raw.responseBody ?? ''
    const payloads: ChatGptPayload[] = []

    if (body.trimStart().startsWith('{')) {
      try {
        payloads.push(JSON.parse(body) as ChatGptPayload)
      } catch {
        return { messages: [], status: 'parse_failed', error: 'INVALID_JSON', parserVersion: PARSER_VERSION }
      }
    } else {
      for (const event of parseSse(body)) {
        const data = event.data.trim()
        if (!data || data === '[DONE]') continue
        try {
          payloads.push(JSON.parse(data) as ChatGptPayload)
        } catch {
          // Telemetry/keepalive frames are not part of the answer.
        }
      }
    }

    let conversationId: string | undefined
    const messages = new Map<string, CapturedMessage>()

    for (const payload of payloads) {
      if (payload.conversation_id) conversationId = payload.conversation_id
      const message = payload.message
      if (!message) continue

      const role = message.author?.role
      if (role !== 'user' && role !== 'assistant') continue
      if (message.recipient && message.recipient !== 'all') continue

      const text = extractText(message)
      if (!text.trim()) continue

      const key = message.id ?? `${role}:0`
      const existing = messages.get(key)
      if (existing) {
        if (text.length > existing.contentMarkdown.length) existing.contentMarkdown = text
        if (message.create_time) existing.createdAt = toIso(message.create_time)
        continue
      }

      messages.set(key, {
        provider: 'chatgpt',
        role,
        providerMessageId: message.id,
        contentMarkdown: text,
        createdAt: toIso(message.create_time),
        captureSource: 'wire_sse',
      })
    }

    const list = [...messages.values()]
    const threadUrl = conversationId ? `https://chatgpt.com/c/${conversationId}` : undefined

    if (list.length === 0) {
      return {
        conversationId,
        threadUrl,
        messages: [],
        status: 'parse_failed',
        error: 'NO_MESSAGES',
        parserVersion: PARSER_VERSION,
      }
    }

    return {
      conversationId,
      threadUrl,
      messages: list,
      parserVersion: PARSER_VERSION,
      meta: { messageCount: list.length },
    }
  },
}

export { PARSER_VERSION as CHATGPT_PARSER_VERSION }
