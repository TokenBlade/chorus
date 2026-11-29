import crypto from 'crypto'
import { getDb } from './db'
import type { DbLike } from './sql'
import type {
  CaptureSource,
  CaptureTurnSlot,
  CaptureTurnView,
  ProviderMessageView,
  RawCapture,
  Role,
} from '../types/capture'
import type { ProviderName } from '../types/provider'
import { ALL_PROVIDERS } from '../types/provider'

export type InsertCaptureInput = {
  id?: string
  provider: ProviderName
  url: string
  method?: string
  contentType?: string
  httpStatus?: number
  requestBody?: string
  responseBody?: string
  bodyPath?: string
  bodyHash?: string
  capturedAt?: string
  parserVersion?: string
  status?: RawCapture['status']
  error?: string
}

export type InsertProviderMessageInput = {
  id?: string
  conversationId?: string | null
  turnId?: string | null
  provider: ProviderName
  threadId?: string | null
  threadUrl?: string | null
  providerMessageId?: string | null
  messageKey: string
  role: Role
  contentMarkdown: string
  contentHash: string
  thinkingText?: string | null
  captureId?: string | null
  captureSource: CaptureSource
  confidence?: number
  createdAt?: string | null
  capturedAt?: string
}

function mapCapture(row: Record<string, unknown>): RawCapture {
  return {
    id: row.id as string,
    provider: row.provider as ProviderName,
    url: row.url as string,
    method: (row.method as string) ?? undefined,
    contentType: (row.content_type as string) ?? undefined,
    httpStatus: (row.http_status as number) ?? undefined,
    requestBody: (row.request_body as string) ?? undefined,
    responseBody: (row.response_body as string) ?? undefined,
    bodyPath: (row.body_path as string) ?? undefined,
    bodyHash: (row.body_hash as string) ?? undefined,
    capturedAt: row.captured_at as string,
    parserVersion: (row.parser_version as string) ?? undefined,
    status: row.status as RawCapture['status'],
    error: (row.error as string) ?? undefined,
  }
}

function mapMessage(row: Record<string, unknown>): ProviderMessageView {
  return {
    id: row.id as string,
    conversationId: (row.conversation_id as string) ?? undefined,
    turnId: (row.turn_id as string) ?? undefined,
    provider: row.provider as ProviderName,
    role: row.role as Role,
    contentMarkdown: row.content_markdown as string,
    contentHash: row.content_hash as string,
    thinkingText: (row.thinking_text as string) ?? undefined,
    threadUrl: (row.thread_url as string) ?? undefined,
    providerMessageId: (row.provider_message_id as string) ?? undefined,
    captureSource: row.capture_source as CaptureSource,
    capturedAt: row.captured_at as string,
  }
}

export function insertCapture(input: InsertCaptureInput, db: DbLike = getDb()): RawCapture {
  const id = input.id ?? crypto.randomUUID()
  const capturedAt = input.capturedAt ?? new Date().toISOString()

  db.prepare(
    `INSERT INTO captures
       (id, provider, url, method, content_type, http_status, request_body, response_body,
        body_path, body_hash, captured_at, parser_version, status, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id, input.provider, input.url, input.method ?? null, input.contentType ?? null,
    input.httpStatus ?? null, input.requestBody ?? null, input.responseBody ?? null,
    input.bodyPath ?? null, input.bodyHash ?? null, capturedAt,
    input.parserVersion ?? null, input.status ?? 'raw', input.error ?? null
  )

  return {
    id,
    provider: input.provider,
    url: input.url,
    method: input.method,
    contentType: input.contentType,
    httpStatus: input.httpStatus,
    requestBody: input.requestBody,
    responseBody: input.responseBody,
    bodyPath: input.bodyPath,
    bodyHash: input.bodyHash,
    capturedAt,
    parserVersion: input.parserVersion,
    status: input.status ?? 'raw',
    error: input.error,
  }
}

export function updateCaptureStatus(
  id: string,
  patch: { status?: RawCapture['status']; error?: string | null; parserVersion?: string | null },
  db: DbLike = getDb()
): void {
  const fields: string[] = []
  const values: unknown[] = []
  if (patch.status !== undefined) {
    fields.push('status = ?')
    values.push(patch.status)
  }
  if (patch.error !== undefined) {
    fields.push('error = ?')
    values.push(patch.error)
  }
  if (patch.parserVersion !== undefined) {
    fields.push('parser_version = ?')
    values.push(patch.parserVersion)
  }
  if (fields.length === 0) return
  values.push(id)
  db.prepare(`UPDATE captures SET ${fields.join(', ')} WHERE id = ?`).run(...values)
}

export function getCapture(id: string, db: DbLike = getDb()): RawCapture | undefined {
  const row = db.prepare('SELECT * FROM captures WHERE id = ?').get(id) as Record<string, unknown> | undefined
  return row ? mapCapture(row) : undefined
}

export function listCaptures(
  filter: {
    provider?: ProviderName
    status?: RawCapture['status']
    since?: string
    limit?: number
    offset?: number
  } = {},
  db: DbLike = getDb()
): RawCapture[] {
  const clauses: string[] = []
  const values: unknown[] = []
  if (filter.provider) {
    clauses.push('provider = ?')
    values.push(filter.provider)
  }
  if (filter.status) {
    clauses.push('status = ?')
    values.push(filter.status)
  }
  if (filter.since) {
    clauses.push('captured_at >= ?')
    values.push(filter.since)
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const limit = Math.max(1, Math.min(filter.limit ?? 200, 1000))
  const offset = Math.max(0, filter.offset ?? 0)
  const rows = db.prepare(
    `SELECT * FROM captures ${where} ORDER BY captured_at DESC LIMIT ? OFFSET ?`
  ).all(...values, limit, offset) as Record<string, unknown>[]
  return rows.map(mapCapture)
}

export function insertProviderMessage(
  input: InsertProviderMessageInput,
  db: DbLike = getDb()
): { id: string; inserted: boolean; updated: boolean } {
  const existing = db.prepare(
    'SELECT * FROM provider_messages WHERE message_key = ?'
  ).get(input.messageKey) as Record<string, unknown> | undefined

  if (existing) {
    const sameContent = existing.content_hash === input.contentHash
    const longer =
      typeof input.contentMarkdown === 'string' &&
      input.contentMarkdown.length > String(existing.content_markdown ?? '').length

    if (sameContent) {
      db.prepare('UPDATE provider_messages SET captured_at = ? WHERE id = ?')
        .run(input.capturedAt ?? new Date().toISOString(), existing.id)
      return { id: existing.id as string, inserted: false, updated: false }
    }

    if (longer) {
      db.prepare(
        `UPDATE provider_messages
            SET content_markdown = ?, content_hash = ?, capture_id = ?, capture_source = ?,
                confidence = ?, captured_at = ?,
                thinking_text = CASE
                  WHEN ? IS NOT NULL AND length(?) > length(COALESCE(thinking_text, ''))
                  THEN ? ELSE thinking_text END
          WHERE id = ?`
      ).run(
        input.contentMarkdown, input.contentHash, input.captureId ?? null,
        input.captureSource, input.confidence ?? 1, input.capturedAt ?? new Date().toISOString(),
        input.thinkingText ?? null, input.thinkingText ?? null, input.thinkingText ?? null,
        existing.id
      )
      return { id: existing.id as string, inserted: false, updated: true }
    }

    // New content is shorter/equal: keep the longer body but still refresh
    // captured_at, per design §8.4 ("same key -> update captured_at").
    db.prepare('UPDATE provider_messages SET captured_at = ? WHERE id = ?')
      .run(input.capturedAt ?? new Date().toISOString(), existing.id)
    return { id: existing.id as string, inserted: false, updated: false }
  }

  const id = input.id ?? crypto.randomUUID()
  db.prepare(
    `INSERT INTO provider_messages
       (id, conversation_id, turn_id, provider, thread_id, thread_url, provider_message_id,
        message_key, role, content_markdown, content_hash, thinking_text, capture_id,
        capture_source, confidence, created_at, captured_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id, input.conversationId ?? null, input.turnId ?? null, input.provider,
    input.threadId ?? null, input.threadUrl ?? null, input.providerMessageId ?? null,
    input.messageKey, input.role, input.contentMarkdown, input.contentHash,
    input.thinkingText ?? null, input.captureId ?? null, input.captureSource,
    input.confidence ?? 1, input.createdAt ?? null, input.capturedAt ?? new Date().toISOString()
  )

  return { id, inserted: true, updated: false }
}

export function getProviderMessage(id: string, db: DbLike = getDb()): ProviderMessageView | undefined {
  const row = db.prepare('SELECT * FROM provider_messages WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined
  return row ? mapMessage(row) : undefined
}

export function findProviderMessageByKey(
  key: string,
  db: DbLike = getDb()
): ProviderMessageView | undefined {
  const row = db.prepare('SELECT * FROM provider_messages WHERE message_key = ?').get(key) as
    | Record<string, unknown>
    | undefined
  return row ? mapMessage(row) : undefined
}

export function listMessagesForTurn(
  turnId: string,
  db: DbLike = getDb()
): ProviderMessageView[] {
  const rows = db.prepare(
    'SELECT * FROM provider_messages WHERE turn_id = ? ORDER BY captured_at ASC'
  ).all(turnId) as Record<string, unknown>[]
  return rows.map(mapMessage)
}

export function listMessagesByThread(
  provider: ProviderName,
  threadId: string,
  db: DbLike = getDb()
): ProviderMessageView[] {
  const rows = db.prepare(
    'SELECT * FROM provider_messages WHERE provider = ? AND thread_id = ? ORDER BY captured_at ASC'
  ).all(provider, threadId) as Record<string, unknown>[]
  return rows.map(mapMessage)
}

export function latestMessageForTurnProvider(
  turnId: string,
  provider: ProviderName,
  db: DbLike = getDb()
): ProviderMessageView | undefined {
  const row = db.prepare(
    `SELECT * FROM provider_messages
      WHERE turn_id = ? AND provider = ?
      ORDER BY captured_at DESC, rowid DESC LIMIT 1`
  ).get(turnId, provider) as Record<string, unknown> | undefined
  return row ? mapMessage(row) : undefined
}

/**
 * Deletes a provider message plus the legacy provider_results mirror it created.
 *
 * Without clearing the mirror, Capture Board's legacy fallback would immediately
 * re-show a deleted capture as "captured (DOM)" and the Answers view would keep
 * the stale text. Ratings FK rows are preserved by clearing content instead of
 * deleting a rated result. synthesis_sources rows are removed first because they
 * reference the message with a foreign key.
 */
export function deleteProviderMessage(id: string, db: DbLike = getDb()): boolean {
  const message = db.prepare(
    'SELECT turn_id, provider, message_key FROM provider_messages WHERE id = ?'
  ).get(id) as
    | { turn_id: string | null; provider: string; message_key: string }
    | undefined

  if (!message) return false

  db.exec('BEGIN')
  try {
    db.prepare('DELETE FROM synthesis_sources WHERE message_id = ?').run(id)
    db.prepare('DELETE FROM provider_messages WHERE id = ?').run(id)

    if (message.turn_id) {
      const results = db.prepare(
        'SELECT id FROM provider_results WHERE query_id = ? AND provider = ? AND message_key = ?'
      ).all(message.turn_id, message.provider, message.message_key) as { id: string }[]

      for (const result of results) {
        const ratings = db.prepare(
          'SELECT 1 AS found FROM ratings WHERE provider_result_id = ? LIMIT 1'
        ).get(result.id) as { found: number } | undefined

        if (ratings) {
          db.prepare(
            `UPDATE provider_results
                SET content_text = NULL, error_message = 'CAPTURE_DELETED',
                    status = 'failed', message_key = NULL, capture_source = NULL,
                    capture_id = NULL, extraction_meta_json = NULL
              WHERE id = ?`
          ).run(result.id)
        } else {
          db.prepare('DELETE FROM provider_results WHERE id = ?').run(result.id)
        }
      }
    }

    db.exec('COMMIT')
    return true
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}


export function findTurnIdByCapture(captureId: string, db: DbLike = getDb()): string | undefined {
  const row = db.prepare(
    'SELECT turn_id FROM provider_messages WHERE capture_id = ? AND turn_id IS NOT NULL ORDER BY rowid ASC LIMIT 1'
  ).get(captureId) as { turn_id: string } | undefined
  return row?.turn_id
}

export function findTurnIdByProviderMessage(
  provider: ProviderName,
  providerMessageId: string,
  db: DbLike = getDb()
): string | undefined {
  if (!providerMessageId) return undefined
  const row = db.prepare(
    `SELECT turn_id FROM provider_messages
      WHERE provider = ? AND provider_message_id = ? AND turn_id IS NOT NULL
      ORDER BY rowid ASC LIMIT 1`
  ).get(provider, providerMessageId) as { turn_id: string } | undefined
  return row?.turn_id
}

export function findTurnIdByContent(
  provider: ProviderName,
  conversationId: string,
  role: Role,
  contentHash: string,
  db: DbLike = getDb()
): string | undefined {
  const row = db.prepare(
    `SELECT turn_id FROM provider_messages
      WHERE provider = ? AND conversation_id = ? AND role = ? AND content_hash = ?
        AND turn_id IS NOT NULL
      ORDER BY rowid ASC LIMIT 1`
  ).get(provider, conversationId, role, contentHash) as { turn_id: string } | undefined
  return row?.turn_id
}

export function findRecentParseFailure(
  provider: ProviderName,
  sinceIso: string,
  db: DbLike = getDb()
): RawCapture | undefined {
  const row = db.prepare(
    `SELECT * FROM captures
      WHERE provider = ? AND status = 'parse_failed' AND captured_at >= ?
      ORDER BY captured_at DESC LIMIT 1`
  ).get(provider, sinceIso) as Record<string, unknown> | undefined
  return row ? mapCapture(row) : undefined
}

/**
 * Derive the six Capture Board slots for a turn (plan §2.4).
 *
 * Priority: provider_messages > legacy provider_results (wire not yet attached)
 * > in-flight capture > recent parse failure > missing.
 */
export function getTurnCaptureView(
  turnId: string,
  activeProviders: Set<ProviderName> = new Set(),
  db: DbLike = getDb()
): CaptureTurnView {
  const query = db.prepare(
    'SELECT id, prompt, created_at, conversation_id FROM queries WHERE id = ?'
  ).get(turnId) as
    | { id: string; prompt: string; created_at: string; conversation_id: string | null }
    | undefined

  if (!query) {
    return {
      turnId,
      prompt: '',
      createdAt: new Date().toISOString(),
      slots: ALL_PROVIDERS.map((p) => ({ provider: p.id, status: 'missing' as const })),
    }
  }

  const messageRows = db.prepare(
    `SELECT * FROM provider_messages
      WHERE turn_id = ? AND role = 'assistant'
      ORDER BY captured_at DESC, rowid DESC`
  ).all(turnId) as Record<string, unknown>[]

  const latestByProvider = new Map<ProviderName, ProviderMessageView>()
  for (const row of messageRows) {
    const message = mapMessage(row)
    if (!latestByProvider.has(message.provider)) latestByProvider.set(message.provider, message)
  }

  const resultRows = db.prepare(
    'SELECT id, provider, content_text, conversation_url, finished_at, started_at, status FROM provider_results WHERE query_id = ?'
  ).all(turnId) as {
    id: string
    provider: string
    content_text: string | null
    conversation_url: string | null
    finished_at: string | null
    started_at: string | null
    status: string
  }[]
  const resultsByProvider = new Map(resultRows.map((row) => [row.provider, row]))

  const since = new Date(new Date(query.created_at).getTime() - 60_000).toISOString()
  const parseFailures = db.prepare(
    `SELECT DISTINCT provider FROM captures
      WHERE status = 'parse_failed' AND captured_at >= ?`
  ).all(since) as { provider: string }[]
  const failedProviders = new Set(parseFailures.map((row) => row.provider))

  const slots: CaptureTurnSlot[] = ALL_PROVIDERS.map(({ id: provider }) => {
    const message = latestByProvider.get(provider)
    if (message) {
      return {
        provider,
        status: message.captureSource === 'clipboard' ? 'manual' : 'captured',
        messageId: message.id,
        charCount: message.contentMarkdown.length,
        capturedAt: message.capturedAt,
        captureSource: message.captureSource,
        threadUrl: message.threadUrl,
      }
    }

    const legacy = resultsByProvider.get(provider)
    if (legacy && legacy.content_text && legacy.content_text.length > 0) {
      return {
        provider,
        status: 'captured',
        charCount: legacy.content_text.length,
        capturedAt: legacy.finished_at ?? legacy.started_at ?? query.created_at,
        captureSource: 'dom',
        threadUrl: legacy.conversation_url ?? undefined,
      }
    }

    if (activeProviders.has(provider)) {
      return { provider, status: 'capturing' }
    }

    if (failedProviders.has(provider)) {
      return { provider, status: 'parse_failed', error: 'PARSE_FAILED' }
    }

    return { provider, status: 'missing' }
  })

  return {
    turnId,
    conversationId: query.conversation_id ?? undefined,
    prompt: query.prompt,
    createdAt: query.created_at,
    slots,
  }
}
