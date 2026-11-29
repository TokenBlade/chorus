import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { getDb } from '../db/db'
import type { DbLike } from '../db/sql'
import { insertCapture } from '../db/captureRepo'
import type { RawCapture } from '../types/capture'
import type { ProviderName } from '../types/provider'

export type IncomingCapture = {
  provider: ProviderName
  url: string
  method?: string
  contentType?: string
  httpStatus?: number
  requestBody?: string
  capturedAt?: string
  readBody?: () => Promise<string>
}

export type CaptureStoreOptions = {
  baseDir: string
  db?: DbLike
  maxBodyBytes?: number
  queueLimit?: number
  bodyReadTimeoutMs?: number
  now?: () => Date
  onStored?: (capture: RawCapture, body: string | undefined) => void
  onOverflow?: (dropped: IncomingCapture) => void
}

const MAX_REQUEST_BODY_BYTES = 256 * 1024

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  }) as Promise<T>
}

/**
 * Raw-first capture storage.
 *
 * The queue is the only blocking-ish part and runs off Playwright's event
 * callbacks: enqueue never throws and never awaits. Bodies over the threshold
 * spill to files; failures still insert a raw row so replay is possible.
 */
export class CaptureStore {
  private readonly baseDir: string
  private readonly db: DbLike
  private maxBodyBytes: number
  private queueLimit: number
  private bodyReadTimeoutMs: number
  private readonly now: () => Date

  onStored: (capture: RawCapture, body: string | undefined) => void
  onOverflow: (dropped: IncomingCapture) => void

  private queue: IncomingCapture[] = []
  private draining = false
  private closed = false
  private waiters: Array<() => void> = []

  constructor(options: CaptureStoreOptions) {
    this.baseDir = options.baseDir
    this.db = options.db ?? getDb()
    this.maxBodyBytes = options.maxBodyBytes ?? 2 * 1024 * 1024
    this.queueLimit = options.queueLimit ?? 100
    this.bodyReadTimeoutMs = options.bodyReadTimeoutMs ?? 600_000
    this.now = options.now ?? (() => new Date())
    this.onStored = options.onStored ?? (() => {})
    this.onOverflow = options.onOverflow ?? (() => {})
  }

  enqueueCapture(input: IncomingCapture): void {
    if (this.queue.length >= this.queueLimit) {
      const dropped = this.queue.shift()
      if (dropped) {
        console.error(
          `[CaptureStore] Queue full (${this.queueLimit}); dropping oldest capture for ${dropped.provider}: ${dropped.url}`
        )
        this.onOverflow(dropped)
      }
    }
    this.queue.push(input)
    void this.drain()
  }

  idle(): Promise<void> {
    if (!this.draining && this.queue.length === 0) return Promise.resolve()
    return new Promise((resolve) => this.waiters.push(resolve))
  }

  async flush(): Promise<void> {
    await this.idle()
  }

  /** Stop accepting work at shutdown so late body reads cannot write after closeDb. */
  close(): void {
    this.closed = true
    this.queue = []
    const waiters = this.waiters.splice(0)
    for (const resolve of waiters) resolve()
  }

  /** Apply settings changes to a live store without dropping queued captures. */
  updateLimits(limits: { maxBodyBytes?: number; bodyReadTimeoutMs?: number; queueLimit?: number }): void {
    if (limits.maxBodyBytes !== undefined) this.maxBodyBytes = limits.maxBodyBytes
    if (limits.bodyReadTimeoutMs !== undefined) this.bodyReadTimeoutMs = limits.bodyReadTimeoutMs
    if (limits.queueLimit !== undefined) this.queueLimit = limits.queueLimit
  }

  readBody(capture: RawCapture): string | undefined {
    if (capture.bodyPath) {
      try {
        return fs.readFileSync(capture.bodyPath, 'utf8')
      } catch (err) {
        console.warn(`[CaptureStore] Could not read body file ${capture.bodyPath}:`, err)
        return undefined
      }
    }
    return capture.responseBody
  }

  cleanupExpiredRaw(retentionDays: number): number {
    if (!Number.isFinite(retentionDays) || retentionDays <= 0) return 0
    const cutoff = new Date(this.now().getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString()
    const rows = this.db.prepare(
      `SELECT id, body_path FROM captures
        WHERE captured_at < ? AND (response_body IS NOT NULL OR body_path IS NOT NULL)`
    ).all(cutoff) as { id: string; body_path: string | null }[]

    for (const row of rows) {
      if (row.body_path) {
        try {
          fs.unlinkSync(row.body_path)
        } catch {
          // File already gone — nothing to do.
        }
      }
      this.db.prepare('UPDATE captures SET response_body = NULL, body_path = NULL WHERE id = ?').run(row.id)
    }
    return rows.length
  }

  private async drain(): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      while (this.queue.length > 0 && !this.closed) {
        const input = this.queue.shift()!
        try {
          await this.process(input)
        } catch (err) {
          console.error('[CaptureStore] Failed to process capture:', err)
        }
      }
    } finally {
      this.draining = false
      if (this.queue.length === 0) {
        const waiters = this.waiters.splice(0)
        for (const resolve of waiters) resolve()
      }
    }
  }

  private async process(input: IncomingCapture): Promise<void> {
    if (this.closed) return
    const capturedAt = input.capturedAt ?? this.now().toISOString()
    let body: string | undefined
    let bodyError: string | undefined

    if (input.readBody) {
      try {
        body = await withTimeout(input.readBody(), this.bodyReadTimeoutMs, 'NO_BODY')
      } catch (err) {
        bodyError = err instanceof Error ? err.message : String(err)
        console.warn(`[CaptureStore] Body read failed for ${input.provider}: ${bodyError}`)
      }
    }

    if (this.closed) return

    if (body === undefined) {
      const capture = insertCapture(
        {
          provider: input.provider,
          url: input.url,
          method: input.method,
          contentType: input.contentType,
          httpStatus: input.httpStatus,
          requestBody: truncate(input.requestBody, MAX_REQUEST_BODY_BYTES),
          capturedAt,
          status: 'parse_failed',
          error: bodyError ?? 'NO_BODY',
        },
        this.db
      )
      this.onStored(capture, undefined)
      return
    }

    const bodyHash = crypto.createHash('sha256').update(body).digest('hex')
    let bodyPath: string | undefined
    let responseBody: string | undefined = body

    if (Buffer.byteLength(body, 'utf8') > this.maxBodyBytes) {
      const month = capturedAt.slice(0, 7)
      const dir = path.join(this.baseDir, month)
      fs.mkdirSync(dir, { recursive: true })
      bodyPath = path.join(dir, `${bodyHash}.txt`)
      fs.writeFileSync(bodyPath, body, 'utf8')
      responseBody = undefined
    }

    const capture = insertCapture(
      {
        provider: input.provider,
        url: input.url,
        method: input.method,
        contentType: input.contentType,
        httpStatus: input.httpStatus,
        requestBody: truncate(input.requestBody, MAX_REQUEST_BODY_BYTES),
        responseBody,
        bodyPath,
        bodyHash,
        capturedAt,
        status: 'raw',
      },
      this.db
    )

    this.onStored(capture, body)
  }
}

function truncate(value: string | undefined, maxBytes: number): string | undefined {
  if (!value) return undefined
  const bytes = Buffer.byteLength(value, 'utf8')
  if (bytes <= maxBytes) return value
  // Byte-aware cut; strip a trailing replacement char if a multi-byte sequence
  // or surrogate pair was split at the boundary.
  return Buffer.from(value, 'utf8')
    .subarray(0, maxBytes)
    .toString('utf8')
    .replace(/\uFFFD$/, '')
}

