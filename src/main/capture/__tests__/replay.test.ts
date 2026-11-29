import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createTestDb, closeTestDb, type TestDb } from '../../db/__tests__/helpers'
import { insertCapture, listCaptures } from '../../db/captureRepo'
import { CaptureStore } from '../store'
import { CaptureNormalizer } from '../normalizer'
import { createDefaultWireRegistry } from '../adapters'
import { replayCaptures } from '../replay'

const SIMPLE_SSE = fs.readFileSync(
  path.join(process.cwd(), 'src/main/capture/__tests__/fixtures/chatgpt/simple.sse.txt'),
  'utf8'
)

describe('replayCaptures', () => {
  let testDb: TestDb
  let dir: string
  let store: CaptureStore
  let normalizer: CaptureNormalizer
  let registry: ReturnType<typeof createDefaultWireRegistry>

  beforeEach(() => {
    testDb = createTestDb()
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorus-replay-'))
    store = new CaptureStore({ baseDir: dir, db: testDb.db })
    normalizer = new CaptureNormalizer({ db: testDb.db, emit: () => {} })
    registry = createDefaultWireRegistry()
  })

  afterEach(() => {
    closeTestDb(testDb)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('reparses raw captures and is idempotent on a second run', () => {
    insertCapture(
      {
        provider: 'chatgpt',
        url: 'https://chatgpt.com/backend-api/conversation',
        httpStatus: 200,
        responseBody: SIMPLE_SSE,
        status: 'raw',
      },
      testDb.db
    )

    const first = replayCaptures({ db: testDb.db, store, normalizer, registry })
    expect(first).toHaveLength(1)
    expect(first[0].status).toBe('parsed')
    expect(first[0].inserted).toBe(2)
    expect(listCaptures({ provider: 'chatgpt' }, testDb.db)[0].status).toBe('parsed')

    const second = replayCaptures({ db: testDb.db, store, normalizer, registry })
    expect(second[0].inserted).toBe(0)
    expect(second[0].skipped).toBe(2)
    const queryCount = testDb.db.prepare('SELECT COUNT(*) AS n FROM queries').get() as { n: number }
    expect(queryCount.n).toBe(1)
  })

  it('supports dry-run without touching messages or capture status', () => {
    insertCapture(
      {
        provider: 'chatgpt',
        url: 'https://chatgpt.com/backend-api/conversation',
        responseBody: SIMPLE_SSE,
        status: 'raw',
      },
      testDb.db
    )
    const results = replayCaptures({ db: testDb.db, store, normalizer, registry, dryRun: true })
    expect(results[0].parsedMessages).toBe(2)
    const messageCount = testDb.db.prepare('SELECT COUNT(*) AS n FROM provider_messages').get() as { n: number }
    expect(messageCount.n).toBe(0)
    expect(listCaptures({ provider: 'chatgpt' }, testDb.db)[0].status).toBe('raw')
  })

  it('dry-run never writes capture status even when the adapter throws', () => {
    const capture = insertCapture(
      {
        provider: 'chatgpt',
        url: 'https://chatgpt.com/backend-api/conversation',
        responseBody: 'not a valid stream',
        status: 'raw',
      },
      testDb.db
    )
    const throwingRegistry = createDefaultWireRegistry()
    throwingRegistry.list().forEach((adapter) => {
      adapter.parse = () => {
        throw new Error('PARSER_BOOM')
      }
    })

    const results = replayCaptures({
      db: testDb.db,
      store,
      normalizer,
      registry: throwingRegistry,
      dryRun: true,
    })
    expect(results[0].error).toBe('PARSER_BOOM')
    expect(listCaptures({ provider: 'chatgpt' }, testDb.db).find((row) => row.id === capture.id)?.status).toBe('raw')
  })

  it('marks a raw capture with no body as parse_failed to stop endless retries', () => {
    const capture = insertCapture(
      {
        provider: 'chatgpt',
        url: 'https://chatgpt.com/backend-api/conversation',
        status: 'raw',
      },
      testDb.db
    )
    const results = replayCaptures({ db: testDb.db, store, normalizer, registry })
    expect(results.find((result) => result.captureId === capture.id)?.error).toBe('NO_BODY')
    expect(listCaptures({ provider: 'chatgpt' }, testDb.db).find((row) => row.id === capture.id)?.status).toBe(
      'parse_failed'
    )
  })

  it('skips providers without a parser and captures without a body', () => {
    insertCapture(
      {
        provider: 'gemini',
        url: 'https://gemini.google.com/_/BardChatUi/data/batchexecute',
        responseBody: '{}',
        status: 'raw',
      },
      testDb.db
    )
    insertCapture(
      {
        provider: 'chatgpt',
        url: 'https://chatgpt.com/backend-api/conversation',
        status: 'raw',
      },
      testDb.db
    )

    const results = replayCaptures({ db: testDb.db, store, normalizer, registry })
    expect(results.find((result) => result.provider === 'gemini')?.error).toBe('NO_PARSER')
    expect(results.find((result) => result.provider === 'chatgpt')?.error).toBe('NO_BODY')
  })
})
