import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createTestDb, closeTestDb, type TestDb } from './helpers'
import { createConversation } from '../conversationRepo'
import { createQuery } from '../queryRepo'
import {
  deleteProviderMessage,
  getCapture,
  getProviderMessage,
  getTurnCaptureView,
  insertCapture,
  insertProviderMessage,
  listCaptures,
  updateCaptureStatus,
} from '../captureRepo'
import { createFullProviderResult } from '../resultRepo'
import { hashContent } from '../../types/capture'

function messageInput(overrides: Record<string, unknown> = {}) {
  const content = (overrides.contentMarkdown as string) ?? 'Hello from GPT'
  return {
    provider: 'chatgpt' as const,
    messageKey: 'chatgpt:thread-1:msg-1',
    role: 'assistant' as const,
    contentMarkdown: content,
    contentHash: hashContent(content),
    captureSource: 'wire_sse' as const,
    ...overrides,
  }
}

describe('captureRepo', () => {
  let testDb: TestDb
  let conversationId: string
  let turnId: string

  beforeEach(() => {
    testDb = createTestDb()
    const conversation = createConversation('Test', 'chorus', testDb.db)
    conversationId = conversation.id
    turnId = createQuery('What is up?', conversationId, testDb.db).id
  })

  afterEach(() => closeTestDb(testDb))

  it('inserts, reads and updates raw captures', () => {
    const capture = insertCapture(
      {
        provider: 'chatgpt',
        url: 'https://chatgpt.com/backend-api/conversation',
        method: 'POST',
        contentType: 'text/event-stream',
        httpStatus: 200,
        responseBody: 'data: {}',
      },
      testDb.db
    )

    expect(getCapture(capture.id, testDb.db)?.responseBody).toBe('data: {}')
    updateCaptureStatus(capture.id, { status: 'parsed' }, testDb.db)
    expect(getCapture(capture.id, testDb.db)?.status).toBe('parsed')
    expect(listCaptures({ provider: 'chatgpt' }, testDb.db)).toHaveLength(1)
  })

  it('dedupes messages by key and only refreshes captured_at', () => {
    const first = insertProviderMessage(
      messageInput({ conversationId, turnId, capturedAt: '2026-01-01T00:00:00.000Z' }),
      testDb.db
    )
    expect(first.inserted).toBe(true)

    const second = insertProviderMessage(
      messageInput({ conversationId, turnId, capturedAt: '2026-01-02T00:00:00.000Z' }),
      testDb.db
    )
    expect(second.inserted).toBe(false)
    expect(second.id).toBe(first.id)

    const view = getProviderMessage(first.id, testDb.db)
    expect(view?.capturedAt).toBe('2026-01-02T00:00:00.000Z')
  })

  it('refreshes captured_at even when the new content is shorter', () => {
    const first = insertProviderMessage(
      messageInput({ conversationId, turnId, contentMarkdown: 'long initial answer', capturedAt: '2026-01-01T00:00:00.000Z' }),
      testDb.db
    )
    insertProviderMessage(
      messageInput({
        conversationId,
        turnId,
        contentMarkdown: 'short',
        contentHash: hashContent('short'),
        capturedAt: '2026-01-03T00:00:00.000Z',
      }),
      testDb.db
    )
    const view = getProviderMessage(first.id, testDb.db)
    expect(view?.contentMarkdown).toBe('long initial answer')
    expect(view?.capturedAt).toBe('2026-01-03T00:00:00.000Z')
  })

  it('keeps the longer content when the same key changes and reports the update', () => {
    const first = insertProviderMessage(
      messageInput({ conversationId, turnId, contentMarkdown: 'short' }),
      testDb.db
    )
    const updated = insertProviderMessage(
      messageInput({
        conversationId,
        turnId,
        contentMarkdown: 'a much longer answer',
        contentHash: hashContent('a much longer answer'),
        thinkingText: 'reasoning',
      }),
      testDb.db
    )
    expect(updated.inserted).toBe(false)
    expect(updated.updated).toBe(true)
    const view = getProviderMessage(first.id, testDb.db)
    expect(view?.contentMarkdown).toBe('a much longer answer')
    expect(view?.thinkingText).toBe('reasoning')
  })

  it('derives capture board slots from messages, legacy results and failures', () => {
    insertProviderMessage(messageInput({ conversationId, turnId }), testDb.db)

    createFullProviderResult(
      {
        queryId: turnId,
        provider: 'claude',
        status: 'completed',
        contentText: 'legacy answer',
        conversationUrl: 'https://claude.ai/chat/abc',
      },
      testDb.db
    )

    insertCapture(
      {
        provider: 'gemini',
        url: 'https://gemini.google.com/app/x',
        capturedAt: new Date().toISOString(),
        status: 'parse_failed',
        error: 'PARSE_FAILED',
      },
      testDb.db
    )

    const view = getTurnCaptureView(turnId, new Set(['deepseek']), testDb.db)
    const byProvider = new Map(view.slots.map((slot) => [slot.provider, slot]))

    expect(byProvider.get('chatgpt')?.status).toBe('captured')
    expect(byProvider.get('chatgpt')?.charCount).toBe('Hello from GPT'.length)
    expect(byProvider.get('claude')?.status).toBe('captured')
    expect(byProvider.get('claude')?.captureSource).toBe('dom')
    expect(byProvider.get('gemini')?.status).toBe('parse_failed')
    expect(byProvider.get('deepseek')?.status).toBe('capturing')
    expect(byProvider.get('moonshot')?.status).toBe('missing')
    expect(view.slots).toHaveLength(6)
  })

  it('deletes messages', () => {
    const inserted = insertProviderMessage(messageInput({ conversationId, turnId }), testDb.db)
    expect(deleteProviderMessage(inserted.id, testDb.db)).toBe(true)
    expect(getProviderMessage(inserted.id, testDb.db)).toBeUndefined()
    expect(deleteProviderMessage(inserted.id, testDb.db)).toBe(false)
  })
})
