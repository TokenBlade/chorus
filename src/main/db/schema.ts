import crypto from 'crypto'
import type { DbLike } from './sql'
import { getColumns } from './sql'

export function createTables(db: DbLike): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      hidden_in_sidebar INTEGER NOT NULL DEFAULT 0,
      origin TEXT NOT NULL DEFAULT 'chorus',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS conversation_provider_threads (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      thread_url TEXT,
      provider_conversation_id TEXT,
      last_seen_at TEXT,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id),
      UNIQUE(conversation_id, provider)
    )
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS queries (
      id TEXT PRIMARY KEY,
      prompt TEXT NOT NULL,
      created_at TEXT NOT NULL,
      conversation_id TEXT,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id)
    )
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS provider_results (
      id TEXT PRIMARY KEY,
      query_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      started_at TEXT,
      finished_at TEXT,
      latency_ms INTEGER,
      content_text TEXT,
      conversation_url TEXT,
      error_message TEXT,
      user_rating TEXT DEFAULT NULL,
      viewed INTEGER DEFAULT 0,
      message_key TEXT,
      capture_source TEXT,
      capture_id TEXT,
      extraction_meta_json TEXT,
      FOREIGN KEY (query_id) REFERENCES queries(id)
    )
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS ratings (
      id TEXT PRIMARY KEY,
      provider_result_id TEXT NOT NULL,
      score INTEGER NOT NULL,
      tags_json TEXT,
      note TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (provider_result_id) REFERENCES provider_results(id)
    )
  `)

  // --- Capture tables (design §8.2) ---

  db.exec(`
    CREATE TABLE IF NOT EXISTS captures (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      url TEXT NOT NULL,
      method TEXT,
      content_type TEXT,
      http_status INTEGER,
      request_body TEXT,
      response_body TEXT,
      body_path TEXT,
      body_hash TEXT,
      captured_at TEXT NOT NULL,
      parser_version TEXT,
      status TEXT NOT NULL DEFAULT 'raw',
      error TEXT
    )
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS provider_messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT,
      turn_id TEXT,
      provider TEXT NOT NULL,
      thread_id TEXT,
      thread_url TEXT,
      provider_message_id TEXT,
      message_key TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL,
      content_markdown TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      thinking_text TEXT,
      capture_id TEXT,
      capture_source TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 1.0,
      created_at TEXT,
      captured_at TEXT NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id),
      FOREIGN KEY (turn_id) REFERENCES queries(id),
      FOREIGN KEY (capture_id) REFERENCES captures(id)
    )
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS synthesis_runs (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      synthesizer_provider TEXT,
      synthesizer_model TEXT,
      strategy TEXT NOT NULL,
      prompt TEXT NOT NULL,
      output TEXT,
      original_output TEXT,
      sources_json TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      error TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      edited_at TEXT,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id),
      FOREIGN KEY (turn_id) REFERENCES queries(id)
    )
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS synthesis_sources (
      synthesis_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      citation_label TEXT NOT NULL,
      PRIMARY KEY (synthesis_id, message_id),
      FOREIGN KEY (synthesis_id) REFERENCES synthesis_runs(id),
      FOREIGN KEY (message_id) REFERENCES provider_messages(id)
    )
  `)

  // --- Migrations for databases created by older versions ---

  migrateConversations(db)
  migrateQueries(db)
  migrateProviderResults(db)
  migrateProviderThreads(db)
  createIndexes(db)
}

function addColumnIfMissing(db: DbLike, table: string, column: string, definition: string): boolean {
  const columns = getColumns(db, table)
  if (columns.includes(column)) return false
  console.log(`[Schema] Migrating ${table}: adding ${column} column`)
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  return true
}

function migrateConversations(db: DbLike): void {
  addColumnIfMissing(db, 'conversations', 'hidden_in_sidebar', 'INTEGER NOT NULL DEFAULT 0')
  addColumnIfMissing(db, 'conversations', 'origin', "TEXT NOT NULL DEFAULT 'chorus'")
}

function migrateProviderThreads(db: DbLike): void {
  addColumnIfMissing(db, 'conversation_provider_threads', 'provider_conversation_id', 'TEXT')
  addColumnIfMissing(db, 'conversation_provider_threads', 'last_seen_at', 'TEXT')
}

function migrateQueries(db: DbLike): void {
  addColumnIfMissing(db, 'queries', 'conversation_id', 'TEXT')

  // Migrate orphaned queries (no conversation_id) into individual conversations.
  const orphans = db
    .prepare('SELECT id, prompt, created_at FROM queries WHERE conversation_id IS NULL')
    .all() as { id: string; prompt: string; created_at: string }[]

  if (orphans.length > 0) {
    console.log(`[Schema] Migrating ${orphans.length} orphaned queries into conversations`)

    const insertConv = db.prepare(
      'INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)'
    )
    const updateQuery = db.prepare('UPDATE queries SET conversation_id = ? WHERE id = ?')

    db.exec('BEGIN')
    try {
      for (const q of orphans) {
        const convId = crypto.randomUUID()
        const title = q.prompt.slice(0, 60) + (q.prompt.length > 60 ? '...' : '')
        insertConv.run(convId, title, q.created_at, q.created_at)
        updateQuery.run(convId, q.id)
      }
      db.exec('COMMIT')
      console.log('[Schema] Migration complete')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
}

function migrateProviderResults(db: DbLike): void {
  addColumnIfMissing(db, 'provider_results', 'user_rating', 'TEXT DEFAULT NULL')
  addColumnIfMissing(db, 'provider_results', 'viewed', 'INTEGER DEFAULT 0')
  addColumnIfMissing(db, 'provider_results', 'message_key', 'TEXT')
  addColumnIfMissing(db, 'provider_results', 'capture_source', 'TEXT')
  addColumnIfMissing(db, 'provider_results', 'capture_id', 'TEXT')
  addColumnIfMissing(db, 'provider_results', 'extraction_meta_json', 'TEXT')
}

function createIndexes(db: DbLike): void {
  const indexes = [
    'CREATE INDEX IF NOT EXISTS idx_captures_provider_time ON captures(provider, captured_at)',
    'CREATE INDEX IF NOT EXISTS idx_captures_status ON captures(status, captured_at)',
    'CREATE INDEX IF NOT EXISTS idx_messages_turn ON provider_messages(turn_id, provider)',
    'CREATE INDEX IF NOT EXISTS idx_messages_thread ON provider_messages(provider, thread_id)',
    'CREATE INDEX IF NOT EXISTS idx_messages_conversation ON provider_messages(conversation_id, captured_at)',
    'CREATE INDEX IF NOT EXISTS idx_threads_provider_conv ON conversation_provider_threads(provider, provider_conversation_id)',
    'CREATE INDEX IF NOT EXISTS idx_results_message_key ON provider_results(message_key)',
  ]
  for (const sql of indexes) db.exec(sql)
}
