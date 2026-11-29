import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createTestDb, closeTestDb, type TestDb } from '../../db/__tests__/helpers'
import { CaptureNormalizer } from '../../capture/normalizer'
import {
  captureTextFromVisiblePage,
  captureTextToTurn,
  providerForPageUrl,
} from '../manualCapture'
import { createConversation, upsertProviderThread } from '../../db/conversationRepo'
import { createQuery } from '../../db/queryRepo'
import { listMessagesForTurn } from '../../db/captureRepo'

describe('manualCapture', () => {
  let testDb: TestDb
  let normalizer: CaptureNormalizer

  beforeEach(() => {
    testDb = createTestDb()
    normalizer = new CaptureNormalizer({ db: testDb.db, emit: () => {} })
  })

  afterEach(() => closeTestDb(testDb))

  it('captures clipboard text into an explicit turn', () => {
    const conversation = createConversation('Turn target', 'chorus', testDb.db)
    const turnId = createQuery('Q', conversation.id, testDb.db).id
    upsertProviderThread(
      conversation.id,
      'claude',
      'https://claude.ai/chat/abc',
      'conv-abc',
      null,
      testDb.db
    )

    const result = captureTextToTurn({
      normalizer,
      turnId,
      provider: 'claude',
      text: 'A manually copied answer',
      db: testDb.db,
    })

    expect(result.charCount).toBe(24)
    expect(result.conversationId).toBe(conversation.id)

    const messages = listMessagesForTurn(turnId, testDb.db)
    expect(messages).toHaveLength(1)
    expect(messages[0].captureSource).toBe('clipboard')
    expect(messages[0].threadUrl).toBe('https://claude.ai/chat/abc')

    const resultRow = testDb.db.prepare(
      'SELECT content_text, capture_source FROM provider_results WHERE query_id = ? AND provider = ?'
    ).get(turnId, 'claude') as { content_text: string; capture_source: string }
    expect(resultRow.content_text).toBe('A manually copied answer')
    expect(resultRow.capture_source).toBe('clipboard')
  })

  it('rejects empty text, unknown providers and missing turns', () => {
    expect(() =>
      captureTextToTurn({ normalizer, turnId: 'x', provider: 'claude', text: '   ', db: testDb.db })
    ).toThrow('CLIPBOARD_EMPTY')

    expect(() =>
      captureTextToTurn({ normalizer, turnId: 'x', provider: 'nope' as never, text: 'hi', db: testDb.db })
    ).toThrow('UNKNOWN_PROVIDER')

    expect(() =>
      captureTextToTurn({ normalizer, turnId: 'missing', provider: 'claude', text: 'hi', db: testDb.db })
    ).toThrow('TURN_NOT_FOUND')
  })

  it('captures from a visible page into the thread latest turn', () => {
    const result = captureTextFromVisiblePage({
      normalizer,
      provider: 'chatgpt',
      threadUrl: 'https://chatgpt.com/c/hotkey',
      text: 'Hotkey answer',
    })

    expect(result.charCount).toBe(13)
    const messages = listMessagesForTurn(result.turnId, testDb.db)
    expect(messages).toHaveLength(1)
    expect(messages[0].captureSource).toBe('clipboard')

    // A second hotkey capture stays on the same turn.
    const second = captureTextFromVisiblePage({
      normalizer,
      provider: 'chatgpt',
      threadUrl: 'https://chatgpt.com/c/hotkey',
      text: 'Another answer',
    })
    expect(second.turnId).toBe(result.turnId)
    const queryCount = testDb.db.prepare('SELECT COUNT(*) AS n FROM queries').get() as { n: number }
    expect(queryCount.n).toBe(1)
  })

  it('maps page URLs to providers', () => {
    expect(providerForPageUrl('https://kimi.com/chat/1')).toBe('moonshot')
    expect(providerForPageUrl('https://example.com/x')).toBeNull()
  })
})
