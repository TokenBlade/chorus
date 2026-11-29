import { DatabaseSync } from 'node:sqlite'
import { createTables } from '../schema'
import type { DbLike } from '../sql'

export type TestDb = {
  db: DbLike
  raw: DatabaseSync
}

/**
 * In-memory SQLite for repository tests.
 *
 * Production uses better-sqlite3 compiled for Electron's ABI, which cannot be
 * loaded by vitest. The data layer only relies on exec/prepare/run/get/all, all
 * of which node:sqlite supports.
 */
export function createTestDb(): TestDb {
  const raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  const db = raw as unknown as DbLike
  createTables(db)
  return { db, raw }
}

export function closeTestDb(testDb: TestDb): void {
  try {
    testDb.raw.close()
  } catch {
    // Already closed.
  }
}
