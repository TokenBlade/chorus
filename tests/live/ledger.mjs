import { DatabaseSync } from 'node:sqlite'
import { closeSync, openSync, lstatSync } from 'node:fs'

// Units are 10^-8 CNY. Prices are hundredths of CNY per million tokens.
// DeepSeek-V4.1-Flash-1214, peak rates checked 2026-12-19.
export const budget = 5_000_000_000
export const context = 1_048_576
export const output = 512
export const hold = 200 * context + 800 * output
export const campaign = 'v2-mvp-flash-smoke-1'

export function initialize(path) {
  closeSync(openSync(path, 'wx', 0o600))
  const db = new DatabaseSync(path)
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE calls(id TEXT PRIMARY KEY, reserved INTEGER NOT NULL CHECK(reserved > 0),
        charge INTEGER CHECK(charge BETWEEN 1 AND reserved), usage TEXT, created INTEGER NOT NULL) STRICT;
      PRAGMA application_id=1128813140;
      PRAGMA user_version=1;
      COMMIT;`)
  } finally { db.close() }
}

export class Ledger {
  #db
  constructor(path) {
    const file = lstatSync(path)
    if (!file.isFile() || file.mode & 0o077 || file.uid !== process.getuid()) throw Error('Unsafe ledger')
    this.#db = new DatabaseSync(path)
    try {
      this.#db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL')
      if (this.#db.prepare('PRAGMA application_id').get().application_id !== 1128813140 ||
          this.#db.prepare('PRAGMA user_version').get().user_version !== 1 ||
          this.#db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw Error('Invalid ledger')
      this.balance()
    } catch (e) { this.close(); throw e }
  }
  close() { this.#db.close() }

  balance() {
    const { spent, pending } = this.#db.prepare(`
      SELECT coalesce(sum(charge),0) spent,
      coalesce(sum(CASE WHEN charge IS NULL THEN reserved ELSE 0 END),0) pending FROM calls`).get()
    const available = budget - spent - pending
    if (![spent, pending, available].every(n => Number.isSafeInteger(n) && n >= 0))
      throw Error('Invalid ledger totals')
    return { spent, pending, available }
  }

  pending(id) {
    return this.#db.prepare('SELECT reserved FROM calls WHERE id=? AND charge IS NULL').get(id)?.reserved
  }

  reserve(id) {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      if (!id || this.balance().available < hold) throw Error('Budget insufficient')
      this.#db.prepare('INSERT INTO calls(id,reserved,created) VALUES (?,?,?)').run(id, hold, Date.now())
      this.#db.exec('COMMIT')
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      throw error
    }
  }

  // Omitted or inconsistent counters keep the full hold. A known usage
  // report is conservatively settled at peak rates even off peak.
  settle(id, usage) {
    const { inputTokens: input, cacheReadTokens: hit = 0, cacheWriteTokens: write = 0,
      outputTokens: out, totalTokens: total } = usage ?? {}
    if (![input, hit, write, out, total].every(n => Number.isSafeInteger(n) && n >= 0) ||
        !out || !input && !hit && !write || out > output ||
        input + hit + write > context || total !== input + hit + write + out) return false
    const charge = 200 * (input + write) + 4 * hit + 800 * out
    const result = this.#db.prepare('UPDATE calls SET charge=?,usage=? WHERE id=? AND charge IS NULL')
      .run(charge, JSON.stringify({ input, hit, write, out, total }), id)
    if (result.changes !== 1) throw Error('No pending call')
    return true
  }
}
