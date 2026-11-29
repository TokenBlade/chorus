import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createTestDb, closeTestDb, type TestDb } from './helpers'
import { createConversation } from '../conversationRepo'
import { createQuery } from '../queryRepo'
import { insertProviderMessage } from '../captureRepo'
import { hashContent } from '../../types/capture'
import {
  getSynthesisRun,
  insertSynthesisRun,
  listSynthesisRuns,
  parseSourcesJson,
  replaceSynthesisSources,
  updateSynthesisRun,
} from '../synthesisRepo'

describe('synthesisRepo', () => {
  let testDb: TestDb
  let conversationId: string
  let turnId: string

  beforeEach(() => {
    testDb = createTestDb()
    conversationId = createConversation('Test', 'chorus', testDb.db).id
    turnId = createQuery('Question?', conversationId, testDb.db).id
  })

  afterEach(() => closeTestDb(testDb))

  it('creates, updates and lists runs with sources', () => {
    const id = insertSynthesisRun(
      {
        conversationId,
        turnId,
        strategy: 'single_pass',
        prompt: 'synthetic prompt',
        sourcesJson: JSON.stringify({ seed: 42, sources: [] }),
      },
      testDb.db
    )

    updateSynthesisRun(
      id,
      {
        status: 'completed',
        output: 'final output',
        originalOutput: 'final output',
        completedAt: '2026-02-01T00:00:00.000Z',
      },
      testDb.db
    )

    const run = getSynthesisRun(id, testDb.db)
    expect(run?.status).toBe('completed')
    expect(run?.output).toBe('final output')
    expect(run?.strategy).toBe('single_pass')
    expect(run?.sources).toEqual([])

    const all = listSynthesisRuns(conversationId, testDb.db)
    expect(all).toHaveLength(1)
  })

  it('replaces sources without duplicates', () => {
    const id = insertSynthesisRun(
      { conversationId, turnId, strategy: 'single_pass', prompt: 'p' },
      testDb.db
    )

    const m1 = insertProviderMessage(
      {
        conversationId,
        turnId,
        provider: 'chatgpt',
        messageKey: 'm1',
        role: 'assistant',
        contentMarkdown: 'answer A',
        contentHash: hashContent('answer A'),
        captureSource: 'wire_sse',
      },
      testDb.db
    ).id
    const m2 = insertProviderMessage(
      {
        conversationId,
        turnId,
        provider: 'claude',
        messageKey: 'm2',
        role: 'assistant',
        contentMarkdown: 'answer B',
        contentHash: hashContent('answer B'),
        captureSource: 'wire_sse',
      },
      testDb.db
    ).id

    replaceSynthesisSources(
      id,
      [
        { label: 'A', messageId: m1, provider: 'chatgpt', charCount: 10 },
        { label: 'B', messageId: m2, provider: 'claude', charCount: 20 },
      ],
      testDb.db
    )

    expect(getSynthesisRun(id, testDb.db)?.sources.map((source) => source.label)).toEqual(['A', 'B'])

    replaceSynthesisSources(
      id,
      [{ label: 'A', messageId: m1, provider: 'chatgpt', charCount: 10 }],
      testDb.db
    )
    expect(getSynthesisRun(id, testDb.db)?.sources).toHaveLength(1)
  })

  it('parses sources_json defensively', () => {
    expect(parseSourcesJson(JSON.stringify({ seed: 1, sources: [] }))?.seed).toBe(1)
    expect(parseSourcesJson('not json')).toBeUndefined()
    expect(parseSourcesJson(JSON.stringify({ seed: 'x' }))).toBeUndefined()
    expect(parseSourcesJson(null)).toBeUndefined()
  })
})
