import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import type { Attempt, Evidence, Output, Reply, Request, Snapshot, Store, Turn } from './contracts.ts'

function parse<T>(row?: Record<string, unknown>): T {
  if (!row || typeof row.data !== 'string') throw new Error('Missing Chorus record')
  return JSON.parse(row.data)
}

export class SQLiteStore implements Store {
  private readonly db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    try {
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON')
      this.transaction(() => {
        const version = this.db.prepare('PRAGMA user_version').get()?.user_version
        const app = this.db.prepare('PRAGMA application_id').get()?.application_id
        if (version === 1 && app === 1128813139) return
        if (version !== 0 || app !== 0 || this.db.prepare('SELECT 1 FROM sqlite_schema').get())
          throw new Error('Not a supported Chorus V2 database')
        this.db.exec(`
          CREATE TABLE sessions(id TEXT PRIMARY KEY);
          CREATE TABLE threads(session TEXT REFERENCES sessions, service TEXT, id TEXT UNIQUE,
            PRIMARY KEY(session,service));
          CREATE TABLE turns(id TEXT PRIMARY KEY, session TEXT REFERENCES sessions, ordinal INTEGER,
            data TEXT NOT NULL, UNIQUE(session,ordinal));
          CREATE TABLE attempts(id TEXT PRIMARY KEY, turn TEXT REFERENCES turns,
            thread TEXT REFERENCES threads(id), number INTEGER, data TEXT NOT NULL,
            UNIQUE(turn,thread,number));
          CREATE TABLE replies(id TEXT PRIMARY KEY, turn TEXT REFERENCES turns,
            attempt TEXT UNIQUE REFERENCES attempts, data TEXT NOT NULL);
          CREATE TABLE outputs(turn TEXT PRIMARY KEY REFERENCES turns, data TEXT NOT NULL);
          PRAGMA application_id=1128813139;
          PRAGMA user_version=1;
        `)
      })
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
    } catch (e) {
      this.close()
      throw e
    }
  }

  close() { this.db.close() }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw e
    }
  }

  createSession() {
    const id = randomUUID()
    this.db.prepare('INSERT INTO sessions VALUES (?)').run(id)
    return id
  }

  submit(session: string, question: string, services: string[], auto: boolean, deadline: number): Turn {
    if (!question.trim() || services.some(s => !s.trim()) || new Set(services).size !== services.length)
      throw new Error('Invalid question or targets')
    return this.transaction(() => {
      const targets = services.map(service => {
        this.db.prepare('INSERT OR IGNORE INTO threads VALUES (?,?,?)').run(session, service, randomUUID())
        const thread = this.db.prepare('SELECT id FROM threads WHERE session=? AND service=?')
          .get(session, service)!.id as string
        return { service, thread, request: randomUUID() }
      })
      const ordinal = Number(this.db.prepare('SELECT count(*) FROM turns WHERE session=?').get(session)!['count(*)']) + 1
      const turn: Turn = { id: randomUUID(), session, ordinal, question, targets, deadline,
        kind: targets.length ? 'query' : 'direct', auto }
      this.db.prepare('INSERT INTO turns VALUES (?,?,?,?)').run(turn.id, session, ordinal, JSON.stringify(turn))
      return turn
    })
  }

  history(session: string) {
    return this.db.prepare('SELECT id FROM turns WHERE session=? ORDER BY ordinal').all(session)
      .map(row => this.read(String(row.id)))
  }

  read(id: string): Snapshot {
    const turn = parse<Turn>(this.db.prepare('SELECT data FROM turns WHERE id=?').get(id))
    const attempts = this.db.prepare('SELECT data FROM attempts WHERE turn=? ORDER BY rowid').all(id).map(parse<Attempt>)
    const replies = this.db.prepare('SELECT data FROM replies WHERE turn=? ORDER BY rowid').all(id).map(parse<Reply>)
    const result = this.db.prepare('SELECT data FROM outputs WHERE turn=?').get(id)
    return { ...turn, attempts, replies, output: result && parse<Output>(result) }
  }

  start(request: Request, at: number): Attempt {
    return this.transaction(() => {
      const { turn, thread, attempt } = request
      const count = this.db.prepare('SELECT count(*) AS n FROM attempts WHERE turn=? AND thread=?').get(turn, thread)
      // A missing browser journal must not silently turn a follow-up into a
      // new conversation. Only definite non-deliveries can be skipped.
      const prior = this.db.prepare(`SELECT json_extract(data,'$.request') AS id FROM attempts
        WHERE thread=? AND turn<>? AND json_extract(data,'$.received')<>'no'
        ORDER BY rowid DESC LIMIT 1`).get(thread, turn)
      const record: Attempt = { ...request, ...(prior ? { previousRequest: String(prior.id) } : {}),
        started: at, number: Number(count!.n) + 1,
        received: 'unknown', generated: 'unknown', collected: 'unknown' }
      this.db.prepare('INSERT INTO attempts VALUES (?,?,?,?,?)')
        .run(attempt, turn, thread, record.number, JSON.stringify(record))
      return record
    })
  }

  finish(attempt: Attempt, evidence: Evidence, at: number) {
    this.transaction(() => {
      const { answer, ...facts } = evidence
      const record = { ...attempt, ...facts, finished: at }
      const saved = this.db.prepare('UPDATE attempts SET data=? WHERE id=? AND json_extract(data,\'$.finished\') IS NULL')
        .run(JSON.stringify(record), attempt.attempt)
      if (!saved.changes) throw new Error('Attempt already closed')
      if (answer) {
        const reply: Reply = { ...answer, id: randomUUID(), attempt: attempt.attempt, at }
        this.db.prepare('INSERT INTO replies VALUES (?,?,?,?)')
          .run(reply.id, attempt.turn, attempt.attempt, JSON.stringify(reply))
      }
    })
  }

  claim(id: string, trigger: Output['trigger'], at: number, model?: string) {
    return this.transaction(() => {
      const turn = this.read(id)
      if (turn.output || (trigger === 'direct') !== (turn.kind === 'direct')) return
      const selected: string[] = []
      const missing: Output['missing'] = []
      for (const { service } of turn.targets) {
        const reply = turn.replies.findLast(r =>
          r.service === service && r.quality === 'complete' && r.at < turn.deadline)
        if (reply) selected.push(reply.id)
        else {
          const last = turn.attempts.findLast(a => a.service === service)
          missing.push({ service, reason: last?.reason ?? (at >= turn.deadline ? 'deadline' : 'pending') })
        }
      }
      const output: Output = { selected, missing, model, started: at,
        trigger: turn.kind === 'query' && at >= turn.deadline ? 'deadline' : trigger,
        status: turn.kind === 'query' && !selected.length ? 'empty' : !model ? 'disabled' : 'pending' }
      this.db.prepare('INSERT INTO outputs VALUES (?,?)').run(id, JSON.stringify(output))
      return output
    })
  }

  settle(id: string, at: number, body?: string) {
    this.transaction(() => {
      const { output } = this.read(id)
      if (output?.status !== 'pending') throw new Error('No pending invocation')
      output.finished = at
      output.status = body?.trim() ? 'done' : 'unknown'
      if (output.status === 'done') output.body = body
      this.db.prepare('UPDATE outputs SET data=? WHERE turn=?').run(JSON.stringify(output), id)
    })
  }
}
