import type { ProviderWireAdapter } from './types'
import { parseSse } from './sse'
import type { CapturedMessage, RawCapture, WireParseResult } from '../../types/capture'

const PARSER_VERSION = 'zai@1'

type ZaiPayload = {
  id?: string
  conversation_id?: string
  chat_id?: string
  choices?: Array<{
    delta?: { content?: string; reasoning_content?: string }
    message?: { content?: string }
  }>
  v?: string
  text?: string
  content?: string
  delta?: { content?: string; reasoning_content?: string }
  done?: boolean
  type?: string
}

function match(url: URL, contentType?: string, method?: string): number {
  const host = url.hostname.toLowerCase()
  if (host !== 'chat.z.ai' && host !== 'z.ai' && host !== 'www.z.ai') return 0
  if (!/\/api\//.test(url.pathname)) return 0
  if (!/chat|completion|messages/.test(url.pathname)) return 0
  if (method && method.toUpperCase() !== 'POST') return 0
  if (!contentType || !contentType.toLowerCase().includes('text/event-stream')) return 0
  return 1
}

const STATIC_URL_SEGMENTS = new Set([
  'completions',
  'completion',
  'stream',
  'messages',
  'message',
  'chat',
  'chats',
  'api',
  'v1',
])

function conversationIdFromUrl(rawUrl: string): string | undefined {
  try {
    const match = new URL(rawUrl).pathname.match(/\/(?:c|chat|conversations)\/([0-9a-zA-Z_-]+)/)
    const candidate = match?.[1]
    if (!candidate || STATIC_URL_SEGMENTS.has(candidate.toLowerCase())) return undefined
    return candidate
  } catch {
    return undefined
  }
}

function appendChunk(current: string, chunk: string): string {
  if (!chunk) return current
  if (current && chunk.startsWith(current)) return chunk
  return current + chunk
}

function messageContent(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return undefined
  const text = value
    .map((block) =>
      typeof block === 'object' && block !== null && typeof (block as { text?: unknown }).text === 'string'
        ? (block as { text: string }).text
        : ''
    )
    .join('')
  return text || undefined
}

function requestFields(requestBody: string | undefined): { prompt?: string; chatId?: string } {
  if (!requestBody) return {}
  try {
    const parsed = JSON.parse(requestBody) as {
      prompt?: unknown
      chat_id?: unknown
      conversation_id?: unknown
      messages?: unknown
    }
    const chatId =
      typeof parsed.chat_id === 'string'
        ? parsed.chat_id
        : typeof parsed.conversation_id === 'string'
          ? parsed.conversation_id
          : undefined
    let prompt = typeof parsed.prompt === 'string' ? parsed.prompt : undefined
    if (!prompt && Array.isArray(parsed.messages)) {
      for (let i = parsed.messages.length - 1; i >= 0; i--) {
        const message = parsed.messages[i] as { role?: string; content?: unknown }
        if (message?.role === 'user') {
          const content = messageContent(message.content)
          if (content) {
            prompt = content
            break
          }
        }
      }
    }
    return { prompt, chatId }
  } catch {
    return {}
  }
}

/**
 * Z.AI streaming (OpenAI-compatible `choices[].delta.content` plus a few
 * chat.z.ai-specific string frames). Best-effort until a real capture is added.
 */
export const zaiAdapter: ProviderWireAdapter = {
  provider: 'zai',
  parserVersion: PARSER_VERSION,

  match(url: URL, contentType?: string, method?: string): number {
    return match(url, contentType, method)
  },

  parse(raw: RawCapture): WireParseResult {
    const fields = requestFields(raw.requestBody)
    let conversationId = fields.chatId ?? conversationIdFromUrl(raw.url)
    let text = ''
    let thinking = ''
    let done = false

    for (const event of parseSse(raw.responseBody ?? '')) {
      const data = event.data.trim()
      if (!data || data === '[DONE]') continue
      let payload: ZaiPayload
      try {
        payload = JSON.parse(data) as ZaiPayload
      } catch {
        continue
      }

      if (typeof payload.conversation_id === 'string') conversationId = payload.conversation_id
      if (typeof payload.chat_id === 'string') conversationId = payload.chat_id
      if (payload.done === true || payload.type === 'done' || payload.type === 'finish') done = true

      const reasoning =
        payload.delta?.reasoning_content ??
        payload.choices?.[0]?.delta?.reasoning_content
      if (typeof reasoning === 'string') thinking += reasoning

      let chunk = ''
      if (typeof payload.v === 'string') chunk = payload.v
      else if (typeof payload.text === 'string') chunk = payload.text
      else if (typeof payload.content === 'string') chunk = payload.content
      else if (typeof payload.delta?.content === 'string') chunk = payload.delta.content
      else if (typeof payload.choices?.[0]?.delta?.content === 'string') {
        chunk = payload.choices[0].delta.content
      } else if (typeof payload.choices?.[0]?.message?.content === 'string') {
        chunk = payload.choices[0].message.content
      }
      text = appendChunk(text, chunk)
    }

    const prompt = fields.prompt
    let threadHost = 'chat.z.ai'
    try {
      threadHost = new URL(raw.url).hostname
    } catch {
      // Keep the default host.
    }
    const messages: CapturedMessage[] = []
    if (prompt?.trim()) {
      messages.push({ provider: 'zai', role: 'user', contentMarkdown: prompt, captureSource: 'wire_sse' })
    }
    if (text.trim()) {
      messages.push({
        provider: 'zai',
        role: 'assistant',
        contentMarkdown: text,
        thinkingText: thinking.trim() || undefined,
        threadId: conversationId,
        threadUrl: conversationId ? `https://${threadHost}/c/${conversationId}` : undefined,
        captureSource: 'wire_sse',
      })
    }

    if (!text.trim()) {
      return {
        conversationId,
        messages: [],
        status: 'parse_failed',
        error: 'NO_MESSAGES',
        parserVersion: PARSER_VERSION,
        meta: { done },
      }
    }

    return {
      conversationId,
      threadUrl: conversationId ? `https://${threadHost}/c/${conversationId}` : undefined,
      messages,
      parserVersion: PARSER_VERSION,
      meta: { done },
    }
  },
}
