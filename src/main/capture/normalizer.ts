import { getDb } from '../db/db'
import type { DbLike } from '../db/sql'
import {
  createInboxConversation,
  findConversationByProviderConversationId,
  findConversationByThreadUrl,
  getLatestQuery,
  getProviderThread,
  upsertProviderThread,
} from '../db/conversationRepo'
import { createQuery } from '../db/queryRepo'
import {
  getProviderMessage,
  findRecentParseFailure,
  findTurnIdByCapture,
  findTurnIdByContent,
  findTurnIdByProviderMessage,
  insertProviderMessage,
  updateCaptureStatus,
} from '../db/captureRepo'
import {
  createFullProviderResult,
  findProviderResultByQueryProvider,
  updateProviderResult,
} from '../db/resultRepo'
import type {
  CaptureEvent,
  CapturedMessage,
  NormalizeResult,
  ProviderMessageView,
  RawCapture,
  Role,
  WireParseResult,
} from '../types/capture'
import { hashContent, messageKey, normalizeThreadUrl } from '../types/capture'
import type { ProviderName } from '../types/provider'

export type NormalizerOptions = {
  db?: DbLike
  emit?: (event: CaptureEvent) => void
  activeConversationId?: () => string | null
  syncProviderResults?: boolean
  now?: () => Date
}

function errorCode(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message
}

/**
 * Maps captures to conversations/queries/provider_messages.
 *
 * Shared by manual clipboard capture (M1) and wire capture (M2). Never create a
 * second implementation of Inbox/turn resolution elsewhere.
 */
export class CaptureNormalizer {
  private readonly db: DbLike
  private readonly emit: (event: CaptureEvent) => void
  private readonly getActiveConversationId: () => string | null
  private syncResults: boolean
  private readonly now: () => Date

  constructor(options: NormalizerOptions = {}) {
    this.db = options.db ?? getDb()
    this.emit = options.emit ?? (() => {})
    this.getActiveConversationId = options.activeConversationId ?? (() => null)
    this.syncResults = options.syncProviderResults !== false
    this.now = options.now ?? (() => new Date())
  }

  resolveConversation(input: {
    provider: ProviderName
    threadUrl?: string
    providerConversationId?: string
    preferActive?: boolean
  }): { conversationId: string; created: boolean } {
    const { provider, threadUrl, providerConversationId } = input

    if (providerConversationId) {
      const byId = findConversationByProviderConversationId(provider, providerConversationId, this.db)
      if (byId) {
        this.touchThread(byId, provider, threadUrl, providerConversationId)
        return { conversationId: byId, created: false }
      }
    }

    if (threadUrl) {
      const byUrl = findConversationByThreadUrl(provider, threadUrl, this.db)
      if (byUrl) {
        this.touchThread(byUrl, provider, threadUrl, providerConversationId)
        return { conversationId: byUrl, created: false }
      }
    }

    // Only reuse the renderer's active conversation when the provider thread
    // actually points at the same URL/conversation id. Otherwise a capture from
    // an unrelated tab would be filed into the conversation the user is reading.
    if (input.preferActive !== false) {
      const activeId = this.getActiveConversationId()
      if (activeId) {
        const thread = getProviderThread(activeId, provider, this.db)
        const sameThreadId =
          !!providerConversationId && thread?.providerConversationId === providerConversationId
        const sameUrl =
          !!threadUrl && normalizeThreadUrl(thread?.threadUrl) === normalizeThreadUrl(threadUrl)
        if (sameThreadId || sameUrl) {
          this.touchThread(activeId, provider, threadUrl, providerConversationId)
          return { conversationId: activeId, created: false }
        }
      }
    }

    const conversation = createInboxConversation(provider, this.now(), this.db)
    this.touchThread(conversation.id, provider, threadUrl, providerConversationId)
    return { conversationId: conversation.id, created: true }
  }

  resolveTurn(
    conversationId: string,
    options: {
      prompt?: string
      role: Role
      provider: ProviderName
      preferUnfilled?: boolean
    }
  ): string {
    const prompt = (options.prompt ?? '').trim()
    const latest = getLatestQuery(conversationId, this.db)

    if (options.role === 'user') {
      if (
        latest &&
        latest.prompt.trim() === prompt &&
        !this.hasAssistant(latest.id, options.provider)
      ) {
        return latest.id
      }
      return createQuery(prompt || '(captured)', conversationId, this.db).id
    }

    if (options.preferUnfilled) {
      // Wire captures often arrive after the user prompt was already recorded by
      // the send flow. Prefer the newest query that still lacks an answer from
      // this provider, but only when it is genuinely the same conversation.
      const rows = this.db.prepare(
        `SELECT q.id
           FROM queries q
          WHERE q.conversation_id = ?
            AND NOT EXISTS (
              SELECT 1 FROM provider_messages m
               WHERE m.turn_id = q.id AND m.provider = ? AND m.role = 'assistant'
            )
          ORDER BY q.created_at DESC, q.rowid DESC LIMIT 1`
      ).get(conversationId, options.provider) as { id: string } | undefined
      if (rows?.id) return rows.id
    }

    if (latest) return latest.id
    return createQuery('(captured)', conversationId, this.db).id
  }

  insertMessage(input: {
    capture?: RawCapture
    conversationId: string
    turnId: string
    message: CapturedMessage
  }): { id: string; inserted: boolean } {
    const content = input.message.contentMarkdown ?? ''
    if (!content.trim()) {
      return { id: '', inserted: false }
    }

    const thread = getProviderThread(input.conversationId, input.message.provider, this.db)
    const threadUrl = input.message.threadUrl ?? thread?.threadUrl ?? undefined
    const providerConversationId =
      input.message.threadId ?? thread?.providerConversationId ?? undefined
    const threadRef =
      providerConversationId ||
      normalizeThreadUrl(threadUrl) ||
      normalizeThreadUrl(input.capture?.url) ||
      '-'

    const contentHash = hashContent(content)
    const key = messageKey({
      provider: input.message.provider,
      threadRef,
      providerMessageId: input.message.providerMessageId,
      role: input.message.role,
      turnId: input.turnId,
      contentHash,
    })

    const capturedAt = this.now().toISOString()
    const result = insertProviderMessage(
      {
        conversationId: input.conversationId,
        turnId: input.turnId,
        provider: input.message.provider,
        threadId: providerConversationId ?? null,
        threadUrl: threadUrl ?? null,
        providerMessageId: input.message.providerMessageId ?? null,
        messageKey: key,
        role: input.message.role,
        contentMarkdown: content,
        contentHash,
        thinkingText: input.message.thinkingText ?? null,
        captureId: input.capture?.id ?? null,
        captureSource: input.message.captureSource,
        confidence: input.message.confidence ?? 1,
        createdAt: input.message.createdAt ?? null,
        capturedAt,
      },
      this.db
    )

    if ((result.inserted || result.updated) && input.message.role === 'assistant') {
      this.syncProviderResult(input.conversationId, input.turnId, input.message, content, threadUrl, {
        messageKey: key,
        captureSource: input.message.captureSource,
        captureId: input.capture?.id ?? undefined,
      })
    }

    const view = getProviderMessage(result.id, this.db)
    if (view) this.emit({ type: 'message', message: view })
    return result
  }

  normalizeParsed(capture: RawCapture, parsed: WireParseResult): NormalizeResult {
    const empty: NormalizeResult = { conversationId: '', turnId: undefined, messageIds: [], inserted: 0, skipped: 0 }

    if (capture.httpStatus !== undefined && capture.httpStatus >= 400) {
      const code = capture.httpStatus === 429 ? 'RATE_LIMITED' : capture.httpStatus === 401 ? 'AUTH_REQUIRED' : `HTTP_${capture.httpStatus}`
      updateCaptureStatus(capture.id, { status: 'ignored', error: code }, this.db)
      this.emit({ type: 'error', provider: capture.provider, error: code })
      return empty
    }

    if (parsed.status === 'parse_failed') {
      updateCaptureStatus(
        capture.id,
        { status: 'parse_failed', error: parsed.error ?? 'PARSE_FAILED' },
        this.db
      )
      this.emit({ type: 'error', provider: capture.provider, error: parsed.error ?? 'PARSE_FAILED' })
      return empty
    }

    const threadUrl =
      parsed.threadUrl ??
      parsed.messages.find((message) => message.threadUrl)?.threadUrl ??
      threadUrlFromCapture(capture.url)
    const providerConversationId =
      parsed.conversationId ??
      parsed.messages.find((message) => message.threadId)?.threadId ??
      undefined

    let conversation: { conversationId: string; created: boolean } | undefined
    const userPrompt = parsed.messages.find(
      (message) => message.role === 'user' && message.contentMarkdown.trim()
    )?.contentMarkdown
    const activeId = this.getActiveConversationId()

    // Race-safe mapping: the wire capture can land before the send flow has
    // written conversation_provider_threads. If the active conversation's latest
    // query is exactly this prompt and still lacks an answer, file it there.
    if (activeId && userPrompt && !getProviderThread(activeId, capture.provider, this.db)) {
      const latest = getLatestQuery(activeId, this.db)
      if (
        latest &&
        latest.prompt.trim() === userPrompt.trim() &&
        !this.hasAssistant(latest.id, capture.provider)
      ) {
        // Do NOT bind thread_url here: this is a prompt-collision heuristic and
        // a wrong binding would make the send flow navigate the wrong thread.
        // The send flow writes the authoritative thread URL on completion. If it
        // never completes (DOM error), later captures of this thread may land in
        // an Inbox instead; that split is the accepted cost of not guessing.
        conversation = { conversationId: activeId, created: false }
      }
    }

    conversation ??= this.resolveConversation({
      provider: capture.provider,
      threadUrl,
      providerConversationId,
    })

    // A capture that already has messages is being reparsed. Only then may we
    // anchor id-less messages by content; doing so for fresh captures would merge
    // a repeated identical prompt (e.g. "continue") into the previous turn.
    const priorCaptureTurnId = findTurnIdByCapture(capture.id, this.db)
    const isReparse = priorCaptureTurnId !== undefined
    let currentTurnId = priorCaptureTurnId
    const messageIds: string[] = []
    let inserted = 0
    let skipped = 0

    for (const message of parsed.messages) {
      try {
        // Reparsing a capture must land on the same turn instead of creating a
        // duplicate query. Provider message ids are the stable anchor.
        const existingTurnId = message.providerMessageId
          ? findTurnIdByProviderMessage(capture.provider, message.providerMessageId, this.db)
          : isReparse
            ? findTurnIdByContent(
                capture.provider,
                conversation.conversationId,
                message.role,
                hashContent(message.contentMarkdown),
                this.db
              )
            : undefined

        if (existingTurnId) {
          currentTurnId = existingTurnId
        } else if (message.role === 'user') {
          currentTurnId = this.resolveTurn(conversation.conversationId, {
            prompt: message.contentMarkdown,
            role: 'user',
            provider: capture.provider,
          })
        } else if (message.role === 'assistant') {
          if (!currentTurnId) {
            currentTurnId = this.resolveTurn(conversation.conversationId, {
              role: 'assistant',
              provider: capture.provider,
              preferUnfilled: true,
            })
          }
        } else {
          skipped++
          continue
        }

        const result = this.insertMessage({
          capture,
          conversationId: conversation.conversationId,
          turnId: currentTurnId,
          message,
        })
        if (result.inserted) {
          inserted++
          messageIds.push(result.id)
        } else {
          skipped++
          if (result.id) messageIds.push(result.id)
        }
      } catch (err) {
        skipped++
        this.emit({ type: 'error', provider: capture.provider, error: errorCode(err) })
      }
    }

    updateCaptureStatus(
      capture.id,
      {
        status: parsed.status === 'ignored' ? 'ignored' : 'parsed',
        error: parsed.error ?? null,
        parserVersion: parsed.parserVersion ?? capture.parserVersion ?? null,
      },
      this.db
    )

    if (inserted > 0) {
      this.emit({
        type: 'status',
        provider: capture.provider,
        status: 'captured',
        turnId: currentTurnId,
        threadUrl,
      })
    }

    return {
      conversationId: conversation.conversationId,
      turnId: currentTurnId,
      messageIds,
      inserted,
      skipped,
    }
  }

  /**
   * Reparse a stored raw capture with the current adapter (M1 IPC: capture-reparse).
   */
  reparse(capture: RawCapture, parsed: WireParseResult): NormalizeResult {
    return this.normalizeParsed(capture, parsed)
  }

  /** Allow settings changes to take effect without recreating the service. */
  setSyncProviderResults(enabled: boolean): void {
    this.syncResults = enabled
  }

  findRecentFailure(provider: ProviderName, sinceIso: string): RawCapture | undefined {
    return findRecentParseFailure(provider, sinceIso, this.db)
  }

  private touchThread(
    conversationId: string,
    provider: ProviderName,
    threadUrl?: string,
    providerConversationId?: string
  ): void {
    if (!threadUrl && !providerConversationId) return
    upsertProviderThread(
      conversationId,
      provider,
      threadUrl ?? '',
      providerConversationId ?? null,
      this.now().toISOString(),
      this.db
    )
  }

  private hasAssistant(turnId: string, provider: ProviderName): boolean {
    const row = this.db.prepare(
      "SELECT 1 AS found FROM provider_messages WHERE turn_id = ? AND provider = ? AND role = 'assistant' LIMIT 1"
    ).get(turnId, provider) as { found: number } | undefined
    return !!row
  }

  private syncProviderResult(
    conversationId: string,
    turnId: string,
    message: CapturedMessage,
    content: string,
    threadUrl: string | undefined,
    meta: { messageKey: string; captureSource: string; captureId?: string }
  ): void {
    if (!this.syncResults) return

    const existing = findProviderResultByQueryProvider(turnId, message.provider, this.db)
    if (existing) {
      updateProviderResult(
        existing.id,
        {
          status: 'completed',
          contentText: content,
          conversationUrl: threadUrl,
          messageKey: meta.messageKey,
          captureSource: meta.captureSource,
          captureId: meta.captureId,
          extractionMetaJson: JSON.stringify({ conversationId }),
        },
        this.db
      )
      return
    }

    const now = this.now().toISOString()
    createFullProviderResult(
      {
        queryId: turnId,
        provider: message.provider,
        status: 'completed',
        startedAt: message.createdAt ?? now,
        finishedAt: now,
        latencyMs: 0,
        contentText: content,
        conversationUrl: threadUrl,
        messageKey: meta.messageKey,
        captureSource: meta.captureSource,
        captureId: meta.captureId,
        extractionMetaJson: JSON.stringify({ conversationId }),
      },
      this.db
    )
  }
}

/**
 * API endpoints are not valid "open thread" URLs. Only fall back to the capture
 * URL when it looks like a page URL rather than a completion endpoint.
 */
function threadUrlFromCapture(raw: string): string | undefined {
  try {
    const url = new URL(raw)
    const path = url.pathname
    if (
      path.includes('/api/') ||
      path.includes('/backend-api/') ||
      path.endsWith('/completion') ||
      path.includes('/completions')
    ) {
      return undefined
    }
    return url.toString()
  } catch {
    return undefined
  }
}
