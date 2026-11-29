import type { Page } from 'playwright'
import type { DbLike } from '../db/sql'
import { getQuery } from '../db/queryRepo'
import { getProviderThread } from '../db/conversationRepo'
import type { CaptureNormalizer } from '../capture/normalizer'
import { providerForUrl } from '../capture/registry'
import type { ProviderName } from '../types/provider'
import { ALL_PROVIDERS } from '../types/provider'

export type ManualCaptureResult = {
  messageId: string
  provider: ProviderName
  conversationId: string
  turnId: string
  charCount: number
}

export function isKnownProvider(value: string): value is ProviderName {
  return ALL_PROVIDERS.some((provider) => provider.id === value)
}

export function providerForPageUrl(url: string): ProviderName | null {
  return providerForUrl(url)
}

export async function findVisiblePage(pages: Page[]): Promise<Page | null> {
  const open = pages.filter((page) => !page.isClosed())
  if (open.length === 0) return null

  for (let i = open.length - 1; i >= 0; i--) {
    const page = open[i]
    try {
      const visible = await page.evaluate(() => document.visibilityState === 'visible')
      if (visible) return page
    } catch {
      // Page may be navigating or crashed; try the next one.
    }
  }
  // Fallback: the most recently opened page. Better than failing the hotkey.
  return open[open.length - 1]
}

/** Capture clipboard text into an explicitly selected turn (Capture Board paste). */
export function captureTextToTurn(input: {
  normalizer: CaptureNormalizer
  turnId: string
  provider: ProviderName
  text: string
  db?: DbLike
}): ManualCaptureResult {
  const text = input.text ?? ''
  if (!text.trim()) throw new Error('CLIPBOARD_EMPTY')
  if (!isKnownProvider(input.provider)) throw new Error('UNKNOWN_PROVIDER')

  const query = getQuery(input.turnId, input.db)
  if (!query || !query.conversationId) throw new Error('TURN_NOT_FOUND')

  const thread = getProviderThread(query.conversationId, input.provider, input.db)
  const result = input.normalizer.insertMessage({
    conversationId: query.conversationId,
    turnId: input.turnId,
    message: {
      provider: input.provider,
      role: 'assistant',
      contentMarkdown: text,
      threadUrl: thread?.threadUrl ?? undefined,
      threadId: thread?.providerConversationId,
      captureSource: 'clipboard',
      confidence: 1,
    },
  })

  if (!result.id) throw new Error('CLIPBOARD_EMPTY')

  return {
    messageId: result.id,
    provider: input.provider,
    conversationId: query.conversationId,
    turnId: input.turnId,
    charCount: text.length,
  }
}

/**
 * Hotkey path: no explicit turn. Resolve the provider/thread from the visible
 * Chromium tab and attach to that thread's latest turn (design §6.7).
 */
export function captureTextFromVisiblePage(input: {
  normalizer: CaptureNormalizer
  provider: ProviderName
  threadUrl: string
  text: string
}): ManualCaptureResult {
  const text = input.text ?? ''
  if (!text.trim()) throw new Error('CLIPBOARD_EMPTY')
  if (!isKnownProvider(input.provider)) throw new Error('UNKNOWN_PROVIDER')

  const conversation = input.normalizer.resolveConversation({
    provider: input.provider,
    threadUrl: input.threadUrl,
  })
  const turnId = input.normalizer.resolveTurn(conversation.conversationId, {
    role: 'assistant',
    provider: input.provider,
  })
  const result = input.normalizer.insertMessage({
    conversationId: conversation.conversationId,
    turnId,
    message: {
      provider: input.provider,
      role: 'assistant',
      contentMarkdown: text,
      threadUrl: input.threadUrl,
      captureSource: 'clipboard',
      confidence: 1,
    },
  })

  if (!result.id) throw new Error('CLIPBOARD_EMPTY')

  return {
    messageId: result.id,
    provider: input.provider,
    conversationId: conversation.conversationId,
    turnId,
    charCount: text.length,
  }
}
