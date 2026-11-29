import crypto from 'crypto'
import type { ProviderName } from './provider'

export type CaptureSource =
  | 'wire_sse'
  | 'wire_ws'
  | 'wire_json'
  | 'clipboard'
  | 'dom'
  | 'accessibility'
  | 'api'

export type CaptureLifecycle =
  | 'capturing'
  | 'captured'
  | 'manual'
  | 'parse_failed'
  | 'missing'
  | 'waiting'

export type Role = 'user' | 'assistant' | 'system' | 'synthesis'

export type RawCapture = {
  id: string
  provider: ProviderName
  url: string
  method?: string
  contentType?: string
  httpStatus?: number
  requestBody?: string
  responseBody?: string
  bodyPath?: string
  bodyHash?: string
  capturedAt: string
  parserVersion?: string
  status: 'raw' | 'parsed' | 'parse_failed' | 'ignored'
  error?: string
}

export type CapturedMessage = {
  provider: ProviderName
  threadId?: string
  threadUrl?: string
  providerMessageId?: string
  role: Role
  contentMarkdown: string
  thinkingText?: string
  createdAt?: string
  captureSource: CaptureSource
  confidence?: number
}

export type WireParseResult = {
  conversationId?: string
  threadUrl?: string
  messages: CapturedMessage[]
  status?: 'parsed' | 'parse_failed' | 'ignored'
  error?: string
  /** Parser version that produced this result, e.g. "chatgpt@1" (design §7.5). */
  parserVersion?: string
  meta?: Record<string, unknown>
}

export type ProviderMessageView = {
  id: string
  conversationId?: string
  turnId?: string
  provider: ProviderName
  role: Role
  contentMarkdown: string
  contentHash: string
  thinkingText?: string
  threadUrl?: string
  providerMessageId?: string
  captureSource: CaptureSource
  capturedAt: string
}

export type CaptureTurnSlot = {
  provider: ProviderName
  status: CaptureLifecycle
  messageId?: string
  charCount?: number
  capturedAt?: string
  captureSource?: CaptureSource
  threadUrl?: string
  error?: string
}

export type CaptureTurnView = {
  turnId: string
  conversationId?: string
  prompt: string
  createdAt: string
  slots: CaptureTurnSlot[]
}

export type CaptureEvent =
  | { type: 'message'; message: ProviderMessageView }
  | {
      type: 'status'
      provider: ProviderName
      status: CaptureLifecycle
      turnId?: string
      threadUrl?: string
    }
  | { type: 'error'; provider: ProviderName; error: string }

export type NormalizeResult = {
  conversationId: string
  turnId?: string
  messageIds: string[]
  inserted: number
  skipped: number
}

/** sha256 of the trimmed content. Empty content should be rejected before hashing. */
export function hashContent(content: string): string {
  return crypto.createHash('sha256').update(content.trim()).digest('hex')
}

/**
 * Idempotency key for provider_messages.
 *
 * Design §8.4 uses provider + thread + (providerMessageId | contentHash). For
 * captures without a provider message id (clipboard, DOM fallbacks, some wire
 * payloads) that collides across turns when the same text appears again, e.g.
 * repeated "continue" prompts or identical regenerations. Such keys therefore
 * also include role and turn id. Captures WITH a provider id keep the original
 * design key because provider ids are unique per thread.
 */
export function messageKey(input: {
  provider: ProviderName
  threadRef: string
  providerMessageId?: string
  role: Role
  turnId: string
  contentHash: string
}): string {
  const threadRef = input.threadRef || '-'
  if (input.providerMessageId) {
    return `${input.provider}:${threadRef}:${input.providerMessageId}`
  }
  return `${input.provider}:${threadRef}:${input.role}:${input.turnId}:${input.contentHash}`
}

/** Normalize a thread URL for comparison: lowercase host, drop query/hash, trim trailing slash. */
export function normalizeThreadUrl(raw: string | null | undefined): string {
  if (!raw) return ''
  try {
    const url = new URL(raw)
    url.hash = ''
    url.search = ''
    url.hostname = url.hostname.toLowerCase()
    let out = url.toString()
    if (out.endsWith('/')) out = out.slice(0, -1)
    return out
  } catch {
    return raw.trim().replace(/[?#].*$/, '').replace(/\/+$/, '')
  }
}
