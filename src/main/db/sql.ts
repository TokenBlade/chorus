/**
 * Minimal SQLite surface used by the data layer.
 *
 * This intentionally avoids better-sqlite3-only APIs (``db.pragma``,
 * ``db.transaction``) so repositories and migrations can be unit-tested with
 * Node's built-in ``node:sqlite`` while production keeps using better-sqlite3
 * (which is compiled for Electron's ABI and cannot be loaded by vitest).
 */
export interface StatementResult {
  changes: number | bigint
  lastInsertRowid: number | bigint
}

export interface SqlStatement {
  run(...params: unknown[]): StatementResult
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
}

export interface DbLike {
  exec(sql: string): unknown
  prepare(sql: string): SqlStatement
}

export function getColumns(db: DbLike, table: string): string[] {
  const rows = db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as { name: string }[]
  return rows.map((row) => row.name)
}
