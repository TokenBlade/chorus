import type { ProviderWireAdapter } from './types'
import { parseSse } from './sse'
import type { CapturedMessage, RawCapture, WireParseResult } from '../../types/capture'

const PARSER_VERSION = 'deepseek@1'

type DeepSeekPayload = {
  v?: unknown
  p?: string
  chat_session_id?: string
  conversation_id?: string
  thinking_content?: string
}

function match(url: URL, contentType?: string, method?: string): number {
  const host = url.hostname.toLowerCase()
  if (host !== 'chat.deepseek.com') return 0
  if (!url.pathname.includes('/api/v0/chat/completion')) return 0
  if (method && method.toUpperCase() !== 'POST') return 0
  if (!contentType || !contentType.toLowerCase().includes('text/event-stream')) return 0
  return 1
}

function promptFromRequest(requestBody: string | undefined): string | undefined {
  if (!requestBody) return undefined
  try {
    const parsed = JSON.parse(requestBody) as { prompt?: unknown; messages?: unknown }
    if (typeof parsed.prompt === 'string' && parsed.prompt.trim()) return parsed.prompt
    if (Array.isArray(parsed.messages)) {
      for (let i = parsed.messages.length - 1; i >= 0; i--) {
        const message = parsed.messages[i] as { role?: string; content?: unknown }
        if (message?.role === 'user' && typeof message.content === 'string') return message.content
      }
    }
  } catch {
    // Non-JSON request body.
  }
  return undefined
}

function appendChunk(current: string, chunk: string): string {
  if (!chunk) return current
  if (current && chunk.startsWith(current)) return chunk
  return current + chunk
}

function sessionIdFromRequest(requestBody: string | undefined): string | undefined {
  if (!requestBody) return undefined
  try {
    const parsed = JSON.parse(requestBody) as { chat_session_id?: unknown }
    return typeof parsed.chat_session_id === 'string' ? parsed.chat_session_id : undefined
  } catch {
    return undefined
  }
}

/** DeepSeek web SSE: `{"v": "delta"}` frames plus `{"p":"response/status","v":"FINISHED"}`. */
export const deepseekAdapter: ProviderWireAdapter = {
  provider: 'deepseek',
  parserVersion: PARSER_VERSION,

  match(url: URL, contentType?: string, method?: string): number {
    return match(url, contentType, method)
  },

  parse(raw: RawCapture): WireParseResult {
    let sessionId = sessionIdFromRequest(raw.requestBody)
    let text = ''
    let thinking = ''
    let finished = false

    for (const event of parseSse(raw.responseBody ?? '')) {
      const data = event.data.trim()
      if (!data || data === '[DONE]') continue
      let payload: DeepSeekPayload
      try {
        payload = JSON.parse(data) as DeepSeekPayload
      } catch {
        continue
      }

      if (typeof payload.chat_session_id === 'string') sessionId = payload.chat_session_id
      if (typeof payload.conversation_id === 'string') sessionId = payload.conversation_id
      if (typeof payload.thinking_content === 'string') thinking = appendChunk(thinking, payload.thinking_content)

      if (typeof payload.v === 'number' || typeof payload.v === 'object') continue
      if (typeof payload.v !== 'string') continue

      const path = (payload.p ?? '').toLowerCase()
      const value = payload.v

      // Metadata frames share the same {p,v} envelope as content. Allowlist
      // content paths instead of blacklisting a few; otherwise status/session
      // frames corrupt the archived answer (verified with STREAMING + session id).
      if (path.includes('status')) {
        if (/finished|done|complete/i.test(value)) finished = true
        continue
      }
      if (path.includes('thinking') || path.includes('reason')) {
        thinking = appendChunk(thinking, value)
        continue
      }
      if (/session_?id|conversation_?id|chat_?id/.test(path)) {
        sessionId = value
        continue
      }
      const isContent =
        path === '' ||
        path === 'content' ||
        path === 'response/content' ||
        path.endsWith('/content') ||
        path.endsWith('response.content')
      if (!isContent) continue
      text = appendChunk(text, value)
    }

    const prompt = promptFromRequest(raw.requestBody)
    const messages: CapturedMessage[] = []
    if (prompt?.trim()) {
      messages.push({ provider: 'deepseek', role: 'user', contentMarkdown: prompt, captureSource: 'wire_sse' })
    }
    if (text.trim()) {
      messages.push({
        provider: 'deepseek',
        role: 'assistant',
        contentMarkdown: text,
        thinkingText: thinking.trim() || undefined,
        threadId: sessionId,
        threadUrl: sessionId ? `https://chat.deepseek.com/a/chat/s/${sessionId}` : undefined,
        captureSource: 'wire_sse',
      })
    }

    if (!text.trim()) {
      return {
        conversationId: sessionId,
        messages: [],
        status: 'parse_failed',
        error: 'NO_MESSAGES',
        parserVersion: PARSER_VERSION,
        meta: { finished },
      }
    }

    return {
      conversationId: sessionId,
      threadUrl: sessionId ? `https://chat.deepseek.com/a/chat/s/${sessionId}` : undefined,
      messages,
      parserVersion: PARSER_VERSION,
      meta: { finished },
    }
  },
}
