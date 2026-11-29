import type { ProviderWireAdapter } from './types'
import { parseSse } from './sse'
import type { CapturedMessage, RawCapture, WireParseResult } from '../../types/capture'

const PARSER_VERSION = 'claude@1'

type ClaudePayload = {
  type?: string
  message?: {
    id?: string
    role?: string
    conversation_id?: string
  }
  index?: number
  content_block?: { type?: string; text?: string; thinking?: string }
  delta?: {
    type?: string
    text?: string
    thinking?: string
    stop_reason?: string | null
  }
  error?: { message?: string } | string
}

function match(url: URL, contentType?: string, method?: string): number {
  const host = url.hostname.toLowerCase()
  if (host !== 'claude.ai' && host !== 'www.claude.ai') return 0
  // Only the completion stream. GET /chat_conversations/<id> returns full
  // conversation history JSON and must not be stored or parsed as a new answer.
  if (!url.pathname.includes('/completion')) return 0
  if (method && method.toUpperCase() !== 'POST') return 0
  if (!contentType || !contentType.toLowerCase().includes('text/event-stream')) return 0
  return 1
}

function conversationIdFromUrl(url: string): string | undefined {
  try {
    const path = new URL(url).pathname
    const fromConversations = path.match(/\/chat_conversations\/([0-9a-zA-Z-]+)/)
    if (fromConversations) return fromConversations[1]
    const fromChat = path.match(/\/chat\/([0-9a-zA-Z-]+)/)
    if (fromChat) return fromChat[1]
  } catch {
    // Ignore malformed URLs.
  }
  return undefined
}

/** Best-effort extraction of the user's prompt from the request body. */
export function extractClaudePrompt(requestBody: string | undefined): string | undefined {
  if (!requestBody) return undefined
  try {
    const parsed = JSON.parse(requestBody) as Record<string, unknown>
    if (typeof parsed.prompt === 'string' && parsed.prompt.trim()) return parsed.prompt

    if (Array.isArray(parsed.messages)) {
      for (let i = parsed.messages.length - 1; i >= 0; i--) {
        const message = parsed.messages[i] as {
          role?: string
          content?: unknown
        }
        if (message?.role !== 'user') continue
        if (typeof message.content === 'string') return message.content
        if (Array.isArray(message.content)) {
          const text = message.content
            .map((block) =>
              typeof block === 'object' && block !== null && typeof (block as { text?: unknown }).text === 'string'
                ? (block as { text: string }).text
                : ''
            )
            .join('')
          if (text.trim()) return text
        }
      }
    }

    const completion = parsed.completion as { prompt?: unknown } | undefined
    if (completion && typeof completion.prompt === 'string' && completion.prompt.trim()) {
      return completion.prompt
    }
  } catch {
    // Non-JSON request body; no prompt available.
  }
  return undefined
}

/**
 * Claude.ai completion SSE (message_start / content_block_delta / message_stop).
 */
export const claudeAdapter: ProviderWireAdapter = {
  provider: 'claude',
  parserVersion: PARSER_VERSION,

  match(url: URL, contentType?: string, method?: string): number {
    return match(url, contentType, method)
  },

  parse(raw: RawCapture): WireParseResult {
    const body = raw.responseBody ?? ''
    const conversationId = conversationIdFromUrl(raw.url)
    let threadUrl = conversationId ? `https://claude.ai/chat/${conversationId}` : undefined

    let messageId: string | undefined
    let payloadConversationId: string | undefined
    const textBlocks = new Map<number, string>()
    const thinkingBlocks = new Map<number, string>()
    const dataTypes = new Set<string>()
    let errored = false

    if (body.trimStart().startsWith('{')) {
      try {
        const payload = JSON.parse(body) as ClaudePayload
        dataTypes.add(payload.type ?? '')
      } catch {
        return { messages: [], status: 'parse_failed', error: 'INVALID_JSON', parserVersion: PARSER_VERSION }
      }
    }

    for (const event of parseSse(body)) {
      const data = event.data.trim()
      if (!data || data === '[DONE]') continue
      let payload: ClaudePayload
      try {
        payload = JSON.parse(data) as ClaudePayload
      } catch {
        continue
      }

      const type = payload.type ?? event.event
      if (type) dataTypes.add(type)
      if (payload.error) errored = true

      if (payload.message?.conversation_id) payloadConversationId = payload.message.conversation_id
      if (type === 'message_start' && payload.message?.id) {
        messageId = payload.message.id
        continue
      }

      const index = typeof payload.index === 'number' ? payload.index : 0

      if (type === 'content_block_start') {
        if (payload.content_block?.type === 'text' && typeof payload.content_block.text === 'string') {
          textBlocks.set(index, (textBlocks.get(index) ?? '') + payload.content_block.text)
        }
        if (
          payload.content_block?.type === 'thinking' &&
          typeof payload.content_block.thinking === 'string'
        ) {
          thinkingBlocks.set(index, (thinkingBlocks.get(index) ?? '') + payload.content_block.thinking)
        }
        continue
      }

      if (type === 'content_block_delta') {
        const deltaType = payload.delta?.type
        if (deltaType === 'text_delta' && typeof payload.delta?.text === 'string') {
          textBlocks.set(index, (textBlocks.get(index) ?? '') + payload.delta.text)
        } else if (deltaType === 'thinking_delta' && typeof payload.delta?.thinking === 'string') {
          thinkingBlocks.set(index, (thinkingBlocks.get(index) ?? '') + payload.delta.thinking)
        }
      }
    }

    const text = [...textBlocks.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, value]) => value)
      .join('')
    const thinking = [...thinkingBlocks.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, value]) => value)
      .join('')

    const resolvedConversationId = payloadConversationId ?? conversationId
    if (resolvedConversationId) {
      threadUrl = `https://claude.ai/chat/${resolvedConversationId}`
    }
    const messages: CapturedMessage[] = []
    const prompt = extractClaudePrompt(raw.requestBody)
    if (prompt?.trim()) {
      messages.push({
        provider: 'claude',
        role: 'user',
        contentMarkdown: prompt,
        captureSource: 'wire_sse',
      })
    }

    if (text.trim()) {
      messages.push({
        provider: 'claude',
        role: 'assistant',
        providerMessageId: messageId,
        contentMarkdown: text,
        thinkingText: thinking.trim() || undefined,
        captureSource: 'wire_sse',
      })
    }

    if (messages.length === 0 || !messages.some((message) => message.role === 'assistant')) {
      return {
        conversationId: resolvedConversationId,
        threadUrl,
        messages: [],
        status: 'parse_failed',
        error: errored ? 'PROVIDER_ERROR' : 'NO_MESSAGES',
        parserVersion: PARSER_VERSION,
      }
    }

    return {
      conversationId: resolvedConversationId,
      threadUrl,
      messages,
      parserVersion: PARSER_VERSION,
      meta: { messageCount: messages.length, dataTypes: [...dataTypes] },
    }
  },
}

export { PARSER_VERSION as CLAUDE_PARSER_VERSION }
