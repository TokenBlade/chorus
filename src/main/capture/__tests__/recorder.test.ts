import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { BrowserContext, Page, Response } from 'playwright'
import { createTestDb, closeTestDb, type TestDb } from '../../db/__tests__/helpers'
import { createDefaultWireRegistry } from '../adapters'
import { CaptureStore } from '../store'
import { CaptureNormalizer } from '../normalizer'
import { CaptureRecorder, excludePageFromCapture } from '../recorder'
import { listCaptures, listMessagesForTurn } from '../../db/captureRepo'
import type { CaptureEvent } from '../../types/capture'

const SIMPLE_SSE = fs.readFileSync(
  path.join(process.cwd(), 'src/main/capture/__tests__/fixtures/chatgpt/simple.sse.txt'),
  'utf8'
)
const ERROR_SSE = fs.readFileSync(
  path.join(process.cwd(), 'src/main/capture/__tests__/fixtures/chatgpt/error.sse.txt'),
  'utf8'
)

class FakePage extends EventEmitter {
  constructor(private currentUrl: string) {
    super()
  }
  url(): string {
    return this.currentUrl
  }
  mainFrame(): unknown {
    return this
  }
  isClosed(): boolean {
    return false
  }
}

class FakeContext extends EventEmitter {
  constructor(private readonly existingPages: Page[] = []) {
    super()
  }
  pages(): Page[] {
    return this.existingPages
  }
}

type FakeResponseOptions = {
  url?: string
  body?: string
  status?: number
  contentType?: string
  resourceType?: string
  postData?: string | null
  readError?: Error
  method?: string
}

function makeResponse(page: FakePage, options: FakeResponseOptions = {}): Response {
  const url = options.url ?? 'https://chatgpt.com/backend-api/conversation'
  return {
    url: () => url,
    status: () => options.status ?? 200,
    headers: () => ({ 'content-type': options.contentType ?? 'text/event-stream' }),
    frame: () => page,
    finished: async () => {},
    text: async () => {
      if (options.readError) throw options.readError
      return options.body ?? SIMPLE_SSE
    },
    request: () => ({
      resourceType: () => options.resourceType ?? 'fetch',
      postData: () => options.postData ?? '{"action":"next"}',
      method: () => options.method ?? 'POST',
    }),
  } as unknown as Response
}

describe('CaptureRecorder', () => {
  let testDb: TestDb
  let dir: string
  let events: CaptureEvent[]
  let store: CaptureStore
  let normalizer: CaptureNormalizer
  let recorder: CaptureRecorder

  beforeEach(() => {
    testDb = createTestDb()
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorus-recorder-'))
    events = []
    store = new CaptureStore({ baseDir: dir, db: testDb.db })
    normalizer = new CaptureNormalizer({
      db: testDb.db,
      emit: (event) => events.push(event),
    })
  })

  afterEach(() => {
    recorder?.detach()
    closeTestDb(testDb)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  function build(captureMode: 'auto+manual' | 'manual' = 'auto+manual'): void {
    recorder = new CaptureRecorder({
      registry: createDefaultWireRegistry(),
      store,
      normalizer,
      db: testDb.db,
      emit: (event) => events.push(event),
      captureMode: () => captureMode,
      onCaptureStart: (provider) => events.push({ type: 'status', provider, status: 'capturing' }),
      onCaptureEnd: (provider) => events.push({ type: 'status', provider, status: 'captured' }),
    })
  }

  it('captures a provider SSE response and normalizes messages', async () => {
    build()
    const page = new FakePage('https://chatgpt.com/c/conv-123')
    const context = new FakeContext([page as unknown as Page]) as unknown as BrowserContext
    recorder.attach(context)

    page.emit('response', makeResponse(page))
    await store.idle()

    const captures = listCaptures({ provider: 'chatgpt' }, testDb.db)
    expect(captures).toHaveLength(1)
    expect(captures[0].responseBody).toContain('2 + 2 equals 4.')
    expect(captures[0].status).toBe('parsed')
    expect(captures[0].parserVersion).toBe('chatgpt@1')

    const messageRows = testDb.db.prepare('SELECT turn_id FROM provider_messages ORDER BY role ASC')
      .all() as { turn_id: string }[]
    expect(messageRows.length).toBeGreaterThan(0)
    const messages = listMessagesForTurn(messageRows[0].turn_id, testDb.db)
    expect(messages.some((message) => message.role === 'user')).toBe(true)
    expect(messages.some((message) => message.role === 'assistant')).toBe(true)
    expect(events.some((event) => event.type === 'status' && event.status === 'capturing')).toBe(true)
  })

  it('accepts Chromium eventsource responses', async () => {
    build()
    const page = new FakePage('https://chatgpt.com/c/conv-123')
    recorder.attach(new FakeContext([page as unknown as Page]) as unknown as BrowserContext)

    page.emit('response', makeResponse(page, { resourceType: 'eventsource' }))
    await store.idle()
    expect(listCaptures({ provider: 'chatgpt' }, testDb.db)).toHaveLength(1)
  })

  it('ignores unrelated endpoints and resource types', async () => {
    build()
    const page = new FakePage('https://chatgpt.com/c/conv-123')
    recorder.attach(new FakeContext([page as unknown as Page]) as unknown as BrowserContext)

    page.emit('response', makeResponse(page, { url: 'https://chatgpt.com/backend-api/models' }))
    page.emit('response', makeResponse(page, { resourceType: 'document' }))
    await store.idle()
    expect(listCaptures({}, testDb.db)).toHaveLength(0)
  })

  it('ignores JSON conversation-history GETs', async () => {
    build()
    const page = new FakePage('https://chatgpt.com/c/conv-123')
    recorder.attach(new FakeContext([page as unknown as Page]) as unknown as BrowserContext)

    page.emit(
      'response',
      makeResponse(page, {
        url: 'https://chatgpt.com/backend-api/conversation/conv-123',
        contentType: 'application/json',
        method: 'GET',
        body: '{"mapping":{}}',
      })
    )
    await store.idle()
    expect(listCaptures({}, testDb.db)).toHaveLength(0)
  })

  it('keeps raw data when parsing fails', async () => {
    build()
    const page = new FakePage('https://chatgpt.com/c/conv-err')
    recorder.attach(new FakeContext([page as unknown as Page]) as unknown as BrowserContext)

    page.emit('response', makeResponse(page, { body: ERROR_SSE }))
    await store.idle()

    const captures = listCaptures({ provider: 'chatgpt' }, testDb.db)
    expect(captures).toHaveLength(1)
    expect(captures[0].status).toBe('parse_failed')
    const messages = testDb.db.prepare('SELECT COUNT(*) AS n FROM provider_messages').get() as { n: number }
    expect(messages.n).toBe(0)
  })

  it('keeps a raw row when the response body cannot be read', async () => {
    build()
    const page = new FakePage('https://chatgpt.com/c/conv-123')
    recorder.attach(new FakeContext([page as unknown as Page]) as unknown as BrowserContext)

    page.emit('response', makeResponse(page, { readError: new Error('target closed') }))
    await store.idle()

    const [capture] = listCaptures({ provider: 'chatgpt' }, testDb.db)
    expect(capture.status).toBe('parse_failed')
    expect(capture.error).toContain('target closed')
  })

  it('is idempotent across repeated attach/attachPage calls', async () => {
    build()
    const page = new FakePage('https://chatgpt.com/c/conv-123')
    const context = new FakeContext([page as unknown as Page]) as unknown as BrowserContext
    recorder.attach(context)
    recorder.attach(context)
    recorder.attachPage(page as unknown as Page)

    page.emit('response', makeResponse(page))
    await store.idle()
    expect(listCaptures({ provider: 'chatgpt' }, testDb.db)).toHaveLength(1)
  })

  it('does not capture pages excluded for web synthesis', async () => {
    build()
    const page = new FakePage('https://chatgpt.com/c/synthesis')
    recorder.attach(new FakeContext([page as unknown as Page]) as unknown as BrowserContext)
    excludePageFromCapture(page as unknown as Page)

    page.emit('response', makeResponse(page))
    await store.idle()
    expect(listCaptures({}, testDb.db)).toHaveLength(0)
  })

  it('does not capture in manual-only mode', async () => {
    build('manual')
    const page = new FakePage('https://chatgpt.com/c/conv-123')
    recorder.attach(new FakeContext([page as unknown as Page]) as unknown as BrowserContext)

    page.emit('response', makeResponse(page))
    await store.idle()
    expect(listCaptures({}, testDb.db)).toHaveLength(0)
  })

  it('detaches listeners after a page crash', async () => {
    build()
    const page = new FakePage('https://chatgpt.com/c/conv-123')
    recorder.attach(new FakeContext([page as unknown as Page]) as unknown as BrowserContext)

    page.emit('crash')
    page.emit('response', makeResponse(page))
    await store.idle()
    expect(listCaptures({}, testDb.db)).toHaveLength(0)
  })

  it('attaches pages created after context attach', async () => {
    build()
    const context = new FakeContext([]) as unknown as BrowserContext
    recorder.attach(context)

    const page = new FakePage('https://chatgpt.com/c/late')
    ;(context as unknown as EventEmitter).emit('page', page as unknown as Page)
    page.emit('response', makeResponse(page))
    await store.idle()
    expect(listCaptures({ provider: 'chatgpt' }, testDb.db)).toHaveLength(1)
  })
})
