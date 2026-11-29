import { describe, it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { createTables } from '../schema'
import { getColumns } from '../sql'
import type { DbLike } from '../sql'

function tableNames(db: DbLike): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
    .map((row) => row.name)
}

describe('schema: fresh database', () => {
  it('creates all capture/synthesis tables and is idempotent', () => {
    const raw = new DatabaseSync(':memory:')
    const db = raw as unknown as DbLike

    createTables(db)
    createTables(db)

    const tables = tableNames(db)
    for (const table of [
      'conversations',
      'conversation_provider_threads',
      'queries',
      'provider_results',
      'ratings',
      'captures',
      'provider_messages',
      'synthesis_runs',
      'synthesis_sources',
    ]) {
      expect(tables).toContain(table)
    }
    raw.close()
  })

  it('adds the new columns to a fresh database', () => {
    const raw = new DatabaseSync(':memory:')
    const db = raw as unknown as DbLike
    createTables(db)

    expect(getColumns(db, 'conversations')).toContain('origin')
    expect(getColumns(db, 'conversation_provider_threads')).toContain('provider_conversation_id')
    expect(getColumns(db, 'conversation_provider_threads')).toContain('last_seen_at')
    for (const col of ['message_key', 'capture_source', 'capture_id', 'extraction_meta_json']) {
      expect(getColumns(db, 'provider_results')).toContain(col)
    }
    raw.close()
  })
})

describe('schema: migration from an older database', () => {
  it('upgrades old tables, preserves data and migrates orphan queries', () => {
    const raw = new DatabaseSync(':memory:')
    const db = raw as unknown as DbLike

    // Minimal pre-capture schema (before origin / hidden_in_sidebar / threads).
    raw.exec(`
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `)
    raw.exec(`
      CREATE TABLE conversation_provider_threads (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        thread_url TEXT,
        UNIQUE(conversation_id, provider)
      )
    `)
    raw.exec(`
      CREATE TABLE queries (
        id TEXT PRIMARY KEY,
        prompt TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `)
    raw.exec(`
      CREATE TABLE provider_results (
        id TEXT PRIMARY KEY,
        query_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending'
      )
    `)
    raw.exec(`
      CREATE TABLE ratings (
        id TEXT PRIMARY KEY,
        provider_result_id TEXT NOT NULL,
        score INTEGER NOT NULL,
        created_at TEXT NOT NULL
      )
    `)

    raw.prepare(
      'INSERT INTO queries (id, prompt, created_at) VALUES (?, ?, ?)'
    ).run('q-old', 'legacy prompt', '2026-01-01T00:00:00.000Z')

    createTables(db)
    createTables(db)

    const query = db.prepare('SELECT conversation_id FROM queries WHERE id = ?').get('q-old') as {
      conversation_id: string | null
    }
    expect(query.conversation_id).toBeTruthy()

    const conversation = db.prepare('SELECT origin FROM conversations WHERE id = ?').get(query.conversation_id) as {
      origin: string
    }
    expect(conversation.origin).toBe('chorus')

    expect(getColumns(db, 'queries')).toContain('conversation_id')
    expect(getColumns(db, 'provider_results')).toContain('user_rating')
    expect(getColumns(db, 'provider_results')).toContain('viewed')
    expect(tableNames(db)).toContain('captures')
    raw.close()
  })
})
