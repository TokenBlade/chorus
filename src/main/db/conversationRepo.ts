import crypto from 'crypto'
import { getDb } from './db'
import type { DbLike } from './sql'
import type { ConversationRecord, ConversationProviderThread } from '../types/conversation'
import type { ProviderName } from '../types/provider'
import { ALL_PROVIDERS } from '../types/provider'
import { normalizeThreadUrl } from '../types/capture'

function originFromRow(row: { origin?: string | null }): ConversationRecord['origin'] {
  const origin = row.origin
  if (origin === 'captured' || origin === 'synthesis') return origin
  return 'chorus'
}

export function createConversation(
  title: string,
  origin: ConversationRecord['origin'] = 'chorus',
  db: DbLike = getDb()
): ConversationRecord {
  const id = crypto.randomUUID()
  const now = new Date().toISOString()

  db.prepare(
    'INSERT INTO conversations (id, title, hidden_in_sidebar, origin, created_at, updated_at) VALUES (?, ?, 0, ?, ?, ?)'
  ).run(id, title, origin, now, now)

  return { id, title, origin, createdAt: now, updatedAt: now }
}

export function getConversation(id: string, db: DbLike = getDb()): ConversationRecord | undefined {
  const row = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as
    | { id: string; title: string; origin?: string | null; created_at: string; updated_at: string }
    | undefined

  if (!row) return undefined
  return {
    id: row.id,
    title: row.title,
    origin: originFromRow(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function listConversations(db: DbLike = getDb()): ConversationRecord[] {
  const rows = db.prepare(
    'SELECT * FROM conversations WHERE hidden_in_sidebar = 0 ORDER BY updated_at DESC'
  ).all() as {
    id: string
    title: string
    hidden_in_sidebar: number
    origin?: string | null
    created_at: string
    updated_at: string
  }[]

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    origin: originFromRow(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }))
}

export function updateConversationTitle(id: string, title: string, db: DbLike = getDb()): void {
  db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?')
    .run(title, new Date().toISOString(), id)
}

export function hideConversationFromSidebar(id: string, db: DbLike = getDb()): void {
  db.prepare('UPDATE conversations SET hidden_in_sidebar = 1 WHERE id = ?').run(id)
}

export function touchConversation(id: string, db: DbLike = getDb()): void {
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?')
    .run(new Date().toISOString(), id)
}

export function getProviderThreads(
  conversationId: string,
  db: DbLike = getDb()
): ConversationProviderThread[] {
  const rows = db.prepare(
    'SELECT * FROM conversation_provider_threads WHERE conversation_id = ?'
  ).all(conversationId) as {
    id: string
    conversation_id: string
    provider: string
    thread_url: string | null
    provider_conversation_id: string | null
    last_seen_at: string | null
  }[]

  return rows.map((row) => ({
    id: row.id,
    conversationId: row.conversation_id,
    provider: row.provider as ProviderName,
    threadUrl: row.thread_url,
    providerConversationId: row.provider_conversation_id ?? undefined,
    lastSeenAt: row.last_seen_at ?? undefined,
  }))
}

export function getProviderThread(
  conversationId: string,
  provider: ProviderName,
  db: DbLike = getDb()
): ConversationProviderThread | undefined {
  return getProviderThreads(conversationId, db).find((thread) => thread.provider === provider)
}

export function upsertProviderThread(
  conversationId: string,
  provider: ProviderName,
  threadUrl: string,
  providerConversationId?: string | null,
  lastSeenAt?: string | null,
  db: DbLike = getDb()
): void {
  const normalizedUrl = normalizeThreadUrl(threadUrl) || threadUrl
  const seenAt = lastSeenAt ?? new Date().toISOString()
  const existing = db.prepare(
    'SELECT id FROM conversation_provider_threads WHERE conversation_id = ? AND provider = ?'
  ).get(conversationId, provider) as { id: string } | undefined

  if (existing) {
    db.prepare(
      `UPDATE conversation_provider_threads
         SET thread_url = COALESCE(NULLIF(?, ''), thread_url),
             provider_conversation_id = COALESCE(?, provider_conversation_id),
             last_seen_at = ?
       WHERE id = ?`
    ).run(normalizedUrl, providerConversationId ?? null, seenAt, existing.id)
  } else {
    const id = crypto.randomUUID()
    db.prepare(
      `INSERT INTO conversation_provider_threads
         (id, conversation_id, provider, thread_url, provider_conversation_id, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(id, conversationId, provider, normalizedUrl, providerConversationId ?? null, seenAt)
  }
}

export function findConversationByProviderConversationId(
  provider: ProviderName,
  providerConversationId: string,
  db: DbLike = getDb()
): string | undefined {
  if (!providerConversationId) return undefined
  const row = db.prepare(
    'SELECT conversation_id FROM conversation_provider_threads WHERE provider = ? AND provider_conversation_id = ? LIMIT 1'
  ).get(provider, providerConversationId) as { conversation_id: string } | undefined
  return row?.conversation_id
}

export function findConversationByThreadUrl(
  provider: ProviderName,
  threadUrl: string,
  db: DbLike = getDb()
): string | undefined {
  const target = normalizeThreadUrl(threadUrl)
  if (!target) return undefined

  const rows = db.prepare(
    'SELECT conversation_id, thread_url FROM conversation_provider_threads WHERE provider = ?'
  ).all(provider) as { conversation_id: string; thread_url: string | null }[]

  for (const row of rows) {
    if (normalizeThreadUrl(row.thread_url) === target) return row.conversation_id
  }
  return undefined
}

export function createInboxConversation(
  provider: ProviderName,
  date = new Date(),
  db: DbLike = getDb()
): ConversationRecord {
  const label = ALL_PROVIDERS.find((p) => p.id === provider)?.label ?? provider
  const stamp = date.toISOString().slice(0, 16).replace('T', ' ')
  return createConversation(`[Captured] ${label} ${stamp}`, 'captured', db)
}

export type LatestQuery = { id: string; prompt: string; createdAt: string }

export function getLatestQuery(conversationId: string, db: DbLike = getDb()): LatestQuery | undefined {
  const row = db.prepare(
    'SELECT id, prompt, created_at FROM queries WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1'
  ).get(conversationId) as { id: string; prompt: string; created_at: string } | undefined
  return row ? { id: row.id, prompt: row.prompt, createdAt: row.created_at } : undefined
}

export function findLatestQueryNeedingAssistant(
  conversationId: string,
  provider: ProviderName,
  db: DbLike = getDb()
): LatestQuery | undefined {
  return findQueriesNeedingAssistant(conversationId, provider, 10, db)[0]
}

export function findQueriesNeedingAssistant(
  conversationId: string,
  provider: ProviderName,
  limit = 10,
  db: DbLike = getDb()
): LatestQuery[] {
  const rows = db.prepare(
    `SELECT q.id, q.prompt, q.created_at
       FROM queries q
      WHERE q.conversation_id = ?
        AND NOT EXISTS (
          SELECT 1 FROM provider_messages m
           WHERE m.turn_id = q.id AND m.provider = ? AND m.role = 'assistant'
        )
      ORDER BY q.created_at DESC, q.rowid DESC
      LIMIT ?`
  ).all(conversationId, provider, limit) as { id: string; prompt: string; created_at: string }[]
  return rows.map((row) => ({ id: row.id, prompt: row.prompt, createdAt: row.created_at }))
}
