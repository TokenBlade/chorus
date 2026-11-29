import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createTestDb, closeTestDb, type TestDb } from '../../db/__tests__/helpers'
import { CaptureStore } from '../store'
import { insertCapture, listCaptures } from '../../db/captureRepo'
import type { RawCapture } from '../../types/capture'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('CaptureStore', () => {
  let testDb: TestDb
  let dir: string

  beforeEach(() => {
    testDb = createTestDb()
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorus-captures-'))
  })

  afterEach(() => {
    closeTestDb(testDb)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('stores small bodies inline and notifies the consumer', async () => {
    const stored: Array<{ capture: RawCapture; body?: string }> = []
    const store = new CaptureStore({
      baseDir: dir,
      db: testDb.db,
      onStored: (capture, body) => stored.push({ capture, body }),
    })

    store.enqueueCapture({
      provider: 'chatgpt',
      url: 'https://chatgpt.com/backend-api/conversation',
      method: 'POST',
      contentType: 'text/event-stream',
      httpStatus: 200,
      readBody: async () => 'data: {"x":1}\n\n',
    })
    await store.idle()

    expect(stored).toHaveLength(1)
    expect(stored[0].body).toContain('data:')
    const captures = listCaptures({ provider: 'chatgpt' }, testDb.db)
    expect(captures).toHaveLength(1)
    expect(captures[0].responseBody).toContain('data:')
    expect(captures[0].status).toBe('raw')
  })

  it('spills large bodies to disk and can read them back', async () => {
    const store = new CaptureStore({ baseDir: dir, db: testDb.db, maxBodyBytes: 10 })
    store.enqueueCapture({
      provider: 'claude',
      url: 'https://claude.ai/api/completion',
      readBody: async () => 'x'.repeat(4096),
    })
    await store.idle()

    const [capture] = listCaptures({ provider: 'claude' }, testDb.db)
    expect(capture.responseBody).toBeUndefined()
    expect(capture.bodyPath).toBeTruthy()
    expect(fs.existsSync(capture.bodyPath!)).toBe(true)
    expect(store.readBody(capture)?.length).toBe(4096)
    expect(capture.bodyHash).toMatch(/^[a-f0-9]{64}$/)
  })

  it('keeps a raw row when the body cannot be read', async () => {
    const store = new CaptureStore({ baseDir: dir, db: testDb.db })
    store.enqueueCapture({
      provider: 'gemini',
      url: 'https://gemini.google.com/_/BardChatUi/data/batchexecute',
      httpStatus: 200,
      readBody: async () => {
        throw new Error('NO_BODY target closed')
      },
    })
    await store.idle()

    const [capture] = listCaptures({ provider: 'gemini' }, testDb.db)
    expect(capture.status).toBe('parse_failed')
    expect(capture.error).toContain('NO_BODY')
  })

  it('times out slow body reads without dropping the capture', async () => {
    const store = new CaptureStore({
      baseDir: dir,
      db: testDb.db,
      bodyReadTimeoutMs: 20,
    })
    store.enqueueCapture({
      provider: 'chatgpt',
      url: 'https://chatgpt.com/backend-api/conversation',
      readBody: () => new Promise<string>(() => {}),
    })
    await store.idle()

    const [capture] = listCaptures({ provider: 'chatgpt' }, testDb.db)
    expect(capture.status).toBe('parse_failed')
    expect(capture.error).toContain('timed out')
  })

  it('drops the oldest queued capture when the queue is full', async () => {
    const dropped: string[] = []
    const bodies = new Map<string, ReturnType<typeof deferred<string>>>()
    const makeInput = (url: string) => {
      const d = deferred<string>()
      bodies.set(url, d)
      return {
        provider: 'chatgpt' as const,
        url,
        readBody: () => d.promise,
      }
    }

    const store = new CaptureStore({
      baseDir: dir,
      db: testDb.db,
      queueLimit: 2,
      onOverflow: (capture) => dropped.push(capture.url),
    })

    store.enqueueCapture(makeInput('https://chatgpt.com/1'))
    store.enqueueCapture(makeInput('https://chatgpt.com/2'))
    store.enqueueCapture(makeInput('https://chatgpt.com/3'))
    store.enqueueCapture(makeInput('https://chatgpt.com/4'))

    for (const [url, body] of bodies) body.resolve(`body:${url}`)
    bodies.get('https://chatgpt.com/1')?.resolve('body:1')
    await store.idle()

    expect(dropped).toEqual(['https://chatgpt.com/2'])
    const urls = listCaptures({ provider: 'chatgpt' }, testDb.db).map((capture) => capture.url)
    expect(urls).toContain('https://chatgpt.com/1')
    expect(urls).toContain('https://chatgpt.com/3')
    expect(urls).toContain('https://chatgpt.com/4')
    expect(urls).not.toContain('https://chatgpt.com/2')
  })

  it('purges expired raw bodies but keeps metadata rows', () => {
    const old = insertCapture(
      {
        provider: 'chatgpt',
        url: 'https://chatgpt.com/backend-api/conversation',
        capturedAt: '2020-01-01T00:00:00.000Z',
        responseBody: 'old body',
      },
      testDb.db
    )
    const recent = insertCapture(
      {
        provider: 'chatgpt',
        url: 'https://chatgpt.com/backend-api/conversation',
        capturedAt: new Date().toISOString(),
        responseBody: 'recent body',
      },
      testDb.db
    )

    const store = new CaptureStore({ baseDir: dir, db: testDb.db })
    const purged = store.cleanupExpiredRaw(30)
    expect(purged).toBe(1)

    const rows = listCaptures({ provider: 'chatgpt' }, testDb.db)
    const oldRow = rows.find((row) => row.id === old.id)
    const recentRow = rows.find((row) => row.id === recent.id)
    expect(oldRow?.responseBody).toBeUndefined()
    expect(recentRow?.responseBody).toBe('recent body')
    expect(rows).toHaveLength(2)
  })
})
