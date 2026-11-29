import type BetterSqlite3 from 'better-sqlite3'
import path from 'path'
import fs from 'fs'
import { app } from 'electron'
import { createTables } from './schema'
import type { DbLike } from './sql'

// Lazy require keeps vitest (which runs under plain Node, where better-sqlite3
// is compiled for Electron's ABI) from loading the native module just by
// importing repositories. Production still uses better-sqlite3.
let DatabaseCtor: typeof BetterSqlite3 | null = null
let db: BetterSqlite3.Database | null = null

export function getDb(): DbLike {
  if (db) return db

  if (!DatabaseCtor) {
    DatabaseCtor = require('better-sqlite3') as typeof BetterSqlite3
  }

  const dbDir = path.join(app.getPath('userData'), 'data')
  const dbPath = path.join(dbDir, 'app.db')
  fs.mkdirSync(dbDir, { recursive: true })

  db = new DatabaseCtor(dbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')

  createTables(db)

  return db
}

export function closeDb(): void {
  if (db) {
    db.close()
    db = null
  }
}
