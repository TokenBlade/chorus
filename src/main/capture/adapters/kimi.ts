import type { ProviderWireAdapter } from './types'
import { parseSse } from './sse'
import type { CapturedMessage, RawCapture, WireParseResult } from '../../types/capture'

const PARSER_VERSION = 'kimi@1'

type KimiPayload = {
  event?: string
  text?: string
  content?: string
  delta?: { content?: string }
  choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>
  chat_id?: string
  conversation_id?: string
  thinking?: string
  reasoning_content?: string
}

function match(url: URL, contentType?: string, method?: string): number {
  const host = url.hostname.toLowerCase()
  if (!['kimi.com', 'www.kimi.com', 'kimi.moonshot.cn', 'moonshot.cn', 'www.moonshot.cn'].includes(host)) {
    return 0
  }
  if (!/\/api\/chat\//.test(url.pathname)) return 0
  if (!/completion|stream|messages/.test(url.pathname)) return 0
  if (method && method.toUpperCase() !== 'POST') return 0
  if (!contentType || !contentType.toLowerCase().includes('text/event-stream')) return 0
  return 1
}

function appendChunk(current: string, chunk: string): string {
  if (!chunk) return current
  // Some frames resend the full accumulated text instead of a delta.
  if (current && chunk.startsWith(current)) return chunk
  return current + chunk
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
])

function conversationIdFromUrl(rawUrl: string): string | undefined {
  try {
    const match = new URL(rawUrl).pathname.match(/\/api\/chat\/([0-9a-zA-Z_-]+)/)
    const candidate = match?.[1]
    if (!candidate || STATIC_URL_SEGMENTS.has(candidate.toLowerCase())) return undefined
    return candidate
  } catch {
    return undefined
  }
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

/** Kimi web SSE events (`cmpl` / `all_done`), with OpenAI-style fallbacks. */
export const kimiAdapter: ProviderWireAdapter = {
  provider: 'moonshot',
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
      let payload: KimiPayload
      try {
        payload = JSON.parse(data) as KimiPayload
      } catch {
        continue
      }

      if (typeof payload.chat_id === 'string') conversationId = payload.chat_id
      if (typeof payload.conversation_id === 'string') conversationId = payload.conversation_id
      if (typeof payload.thinking === 'string') thinking = appendChunk(thinking, payload.thinking)
      if (typeof payload.reasoning_content === 'string') thinking = appendChunk(thinking, payload.reasoning_content)

      const eventName = payload.event ?? event.event ?? ''
      if (/done|finish|end/i.test(eventName)) done = true

      let chunk = ''
      if (typeof payload.text === 'string') chunk = payload.text
      else if (typeof payload.content === 'string') chunk = payload.content
      else if (typeof payload.delta?.content === 'string') chunk = payload.delta.content
      else if (typeof payload.choices?.[0]?.delta?.content === 'string') {
        chunk = payload.choices[0].delta.content
      } else if (typeof payload.choices?.[0]?.message?.content === 'string') {
        chunk = payload.choices[0].message.content
      }

      if (/thinking|reason/i.test(eventName)) thinking = appendChunk(thinking, chunk)
      else text = appendChunk(text, chunk)
    }

    const prompt = fields.prompt
    let threadHost = 'kimi.com'
    try {
      threadHost = new URL(raw.url).hostname
    } catch {
      // Keep the default host.
    }
    const messages: CapturedMessage[] = []
    if (prompt?.trim()) {
      messages.push({ provider: 'moonshot', role: 'user', contentMarkdown: prompt, captureSource: 'wire_sse' })
    }
    if (text.trim()) {
      messages.push({
        provider: 'moonshot',
        role: 'assistant',
        contentMarkdown: text,
        thinkingText: thinking.trim() || undefined,
        threadId: conversationId,
        threadUrl: conversationId ? `https://${threadHost}/chat/${conversationId}` : undefined,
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
      threadUrl: conversationId ? `https://${threadHost}/chat/${conversationId}` : undefined,
      messages,
      parserVersion: PARSER_VERSION,
      meta: { done },
    }
  },
}
