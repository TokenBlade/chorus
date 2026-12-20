import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import type { Request } from '../../core/src/contracts.ts'

// No prompt or response text. The durable barrier precedes the only action
// that can submit a message. A crash between reservation and click is unknown.
export interface Receipt {
  request: string
  binding: string
  baseline: string[]
  url?: string
  user?: string
  message?: string
  complete?: boolean
}

export function binding(origin: string, r: Request) {
  return createHash('sha256').update(JSON.stringify([
    origin, r.service, r.thread, r.turn, r.request, r.question
  ])).digest('hex')
}

export class Journal {
  private readonly db: DatabaseSync
  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA busy_timeout=3000;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS receipts (
        request TEXT PRIMARY KEY, thread TEXT NOT NULL, data TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS receipt_thread ON receipts(thread);`)
  }

  has(request: string) {
    return !!this.db.prepare('SELECT 1 FROM receipts WHERE request=?').get(request)
  }

  latest(thread: string): Receipt | undefined {
    const row = this.db.prepare('SELECT data FROM receipts WHERE thread=? ORDER BY rowid DESC LIMIT 1').get(thread)
    return row && JSON.parse(String(row.data))
  }

  reserve(thread: string, prior: string | undefined, receipt: Receipt) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (this.latest(thread)?.request !== prior) throw Error('Concurrent change')
      // Older entries serve only as duplicate barriers. Keep the full list
      // of visible message IDs once per thread, not once per turn.
      if (prior) this.db.prepare("UPDATE receipts SET data='{}' WHERE request=?").run(prior)
      this.db.prepare('INSERT INTO receipts VALUES(?,?,?)').run(receipt.request, thread, JSON.stringify(receipt))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  save(receipt: Receipt) {
    if (this.db.prepare('UPDATE receipts SET data=? WHERE request=?')
      .run(JSON.stringify(receipt), receipt.request).changes !== 1) throw Error('Unknown request')
  }

  close() { this.db.close() }
}
