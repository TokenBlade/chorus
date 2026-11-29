import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createTestDb, closeTestDb, type TestDb } from '../../db/__tests__/helpers'
import { CaptureNormalizer } from '../normalizer'
import { deleteProviderMessage, insertCapture, listMessagesForTurn, getCapture } from '../../db/captureRepo'
import { createConversation, upsertProviderThread } from '../../db/conversationRepo'
import { createQuery } from '../../db/queryRepo'
import type { CaptureEvent, RawCapture, WireParseResult } from '../../types/capture'

describe('CaptureNormalizer', () => {
  let testDb: TestDb
  let events: CaptureEvent[]
  let normalizer: CaptureNormalizer
  let activeConversationId: string | null

  beforeEach(() => {
    testDb = createTestDb()
    events = []
    activeConversationId = null
    normalizer = new CaptureNormalizer({
      db: testDb.db,
      emit: (event) => events.push(event),
      activeConversationId: () => activeConversationId,
    })
  })

  afterEach(() => closeTestDb(testDb))

  it('creates an Inbox conversation and reuses the latest turn for manual captures', () => {
    const conversation = normalizer.resolveConversation({
      provider: 'chatgpt',
      threadUrl: 'https://chatgpt.com/c/abc-123?model=1',
    })
    expect(conversation.created).toBe(true)

    const conversationRow = testDb.db.prepare('SELECT title, origin FROM conversations WHERE id = ?')
      .get(conversation.conversationId) as { title: string; origin: string }
    expect(conversationRow.origin).toBe('captured')
    expect(conversationRow.title).toContain('[Captured] ChatGPT')

    const turnId = normalizer.resolveTurn(conversation.conversationId, {
      role: 'assistant',
      provider: 'chatgpt',
    })
    const first = normalizer.insertMessage({
      conversationId: conversation.conversationId,
      turnId,
      message: {
        provider: 'chatgpt',
        role: 'assistant',
        contentMarkdown: 'first manual answer',
        threadUrl: 'https://chatgpt.com/c/abc-123',
        captureSource: 'clipboard',
      },
    })
    expect(first.inserted).toBe(true)

    // A second hotkey press should stay on the same turn, not spam (captured) queries.
    const secondTurnId = normalizer.resolveTurn(conversation.conversationId, {
      role: 'assistant',
      provider: 'chatgpt',
    })
    expect(secondTurnId).toBe(turnId)

    const second = normalizer.insertMessage({
      conversationId: conversation.conversationId,
      turnId: secondTurnId,
      message: {
        provider: 'chatgpt',
        role: 'assistant',
        contentMarkdown: 'second manual answer',
        threadUrl: 'https://chatgpt.com/c/abc-123',
        captureSource: 'clipboard',
      },
    })
    expect(second.inserted).toBe(true)

    const queryCount = testDb.db.prepare('SELECT COUNT(*) AS n FROM queries').get() as { n: number }
    expect(queryCount.n).toBe(1)
    expect(events.filter((event) => event.type === 'message')).toHaveLength(2)
  })

  it('reuses the active conversation only when the provider thread matches', () => {
    const active = createConversation('Active', 'chorus', testDb.db)
    activeConversationId = active.id
    upsertProviderThread(active.id, 'claude', 'https://claude.ai/chat/xyz', null, null, testDb.db)

    const matched = normalizer.resolveConversation({
      provider: 'claude',
      threadUrl: 'https://claude.ai/chat/xyz?foo=1',
    })
    expect(matched.conversationId).toBe(active.id)
    expect(matched.created).toBe(false)

    const unrelated = normalizer.resolveConversation({
      provider: 'claude',
      threadUrl: 'https://claude.ai/chat/other',
    })
    expect(unrelated.conversationId).not.toBe(active.id)
    expect(unrelated.created).toBe(true)
  })

  it('normalizes parsed wire payloads, syncs provider_results and is reparse-safe', () => {
    const capture = insertCapture(
      {
        provider: 'chatgpt',
        url: 'https://chatgpt.com/backend-api/conversation',
        httpStatus: 200,
        responseBody: 'data: x',
        status: 'raw',
      },
      testDb.db
    )

    const parsed: WireParseResult = {
      conversationId: 'wire-conv-1',
      threadUrl: 'https://chatgpt.com/c/wire-conv-1',
      parserVersion: 'chatgpt@1',
      messages: [
        {
          provider: 'chatgpt',
          role: 'user',
          providerMessageId: 'u1',
          contentMarkdown: 'What is 2+2?',
          captureSource: 'wire_sse',
        },
        {
          provider: 'chatgpt',
          role: 'assistant',
          providerMessageId: 'a1',
          contentMarkdown: 'It is 4.',
          captureSource: 'wire_sse',
        },
      ],
    }

    const result = normalizer.normalizeParsed(capture, parsed)
    expect(result.inserted).toBe(2)
    expect(result.turnId).toBeTruthy()

    const conversation = testDb.db.prepare(
      'SELECT title, origin FROM conversations WHERE id = ?'
    ).get(result.conversationId) as { title: string; origin: string }
    expect(conversation.origin).toBe('captured')

    const query = testDb.db.prepare('SELECT prompt FROM queries WHERE id = ?').get(result.turnId!) as {
      prompt: string
    }
    expect(query.prompt).toBe('What is 2+2?')

    const messages = listMessagesForTurn(result.turnId!, testDb.db)
    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant'])
    expect(getCapture(capture.id, testDb.db)?.status).toBe('parsed')
    expect(getCapture(capture.id, testDb.db)?.parserVersion).toBe('chatgpt@1')

    const providerResult = testDb.db.prepare(
      'SELECT content_text, status, message_key FROM provider_results WHERE query_id = ? AND provider = ?'
    ).get(result.turnId!, 'chatgpt') as { content_text: string; status: string; message_key: string }
    expect(providerResult.content_text).toBe('It is 4.')
    expect(providerResult.status).toBe('completed')
    expect(providerResult.message_key).toContain('chatgpt')

    // Reparsing the same raw capture must not create a second query or duplicate messages.
    const reparse = normalizer.normalizeParsed(capture, parsed)
    expect(reparse.inserted).toBe(0)
    expect(reparse.turnId).toBe(result.turnId)
    const queryCount = testDb.db.prepare('SELECT COUNT(*) AS n FROM queries').get() as { n: number }
    expect(queryCount.n).toBe(1)
    expect(listMessagesForTurn(result.turnId!, testDb.db)).toHaveLength(2)
  })

  it('reparses a Claude capture without phantom turns (user message has no provider id)', () => {
    const capture = insertCapture(
      {
        provider: 'claude',
        url: 'https://claude.ai/api/organizations/o/chat_conversations/c/completion',
        httpStatus: 200,
        status: 'raw',
      },
      testDb.db
    )
    const parsed: WireParseResult = {
      parserVersion: 'claude@1',
      conversationId: 'claude-reparse',
      messages: [
        {
          provider: 'claude',
          role: 'user',
          contentMarkdown: 'Claude question',
          captureSource: 'wire_sse',
        },
        {
          provider: 'claude',
          role: 'assistant',
          providerMessageId: 'claude-a1',
          contentMarkdown: 'Claude answer',
          captureSource: 'wire_sse',
        },
      ],
    }

    const first = normalizer.normalizeParsed(capture, parsed)
    const second = normalizer.normalizeParsed(capture, parsed)

    expect(second.turnId).toBe(first.turnId)
    const queryCount = testDb.db.prepare('SELECT COUNT(*) AS n FROM queries').get() as { n: number }
    expect(queryCount.n).toBe(1)
    expect(listMessagesForTurn(first.turnId!, testDb.db)).toHaveLength(2)
  })

  it('creates a new turn for a fresh Claude capture repeating the same prompt', () => {
    const makeParsed = (assistantId: string): WireParseResult => ({
      parserVersion: 'claude@1',
      conversationId: 'claude-repeat',
      messages: [
        {
          provider: 'claude',
          role: 'user',
          contentMarkdown: 'continue',
          captureSource: 'wire_sse',
        },
        {
          provider: 'claude',
          role: 'assistant',
          providerMessageId: assistantId,
          contentMarkdown: `answer ${assistantId}`,
          captureSource: 'wire_sse',
        },
      ],
    })

    const firstCapture = insertCapture(
      {
        provider: 'claude',
        url: 'https://claude.ai/api/organizations/o/chat_conversations/c/completion',
        httpStatus: 200,
        status: 'raw',
      },
      testDb.db
    )
    const first = normalizer.normalizeParsed(firstCapture, makeParsed('a1'))

    const secondCapture = insertCapture(
      {
        provider: 'claude',
        url: 'https://claude.ai/api/organizations/o/chat_conversations/c/completion',
        httpStatus: 200,
        status: 'raw',
      },
      testDb.db
    )
    const second = normalizer.normalizeParsed(secondCapture, makeParsed('a2'))

    expect(second.turnId).toBeTruthy()
    expect(second.turnId).not.toBe(first.turnId)
    const queryCount = testDb.db.prepare('SELECT COUNT(*) AS n FROM queries').get() as { n: number }
    expect(queryCount.n).toBe(2)
    expect(listMessagesForTurn(first.turnId!, testDb.db)).toHaveLength(2)
    expect(listMessagesForTurn(second.turnId!, testDb.db)).toHaveLength(2)
  })

  it('files a wire capture into the active conversation before its thread row exists', () => {
    const active = createConversation('Active race', 'chorus', testDb.db)
    const turn = createQuery('A race prompt', active.id, testDb.db).id
    activeConversationId = active.id

    const capture = insertCapture(
      {
        provider: 'chatgpt',
        url: 'https://chatgpt.com/backend-api/conversation',
        httpStatus: 200,
        status: 'raw',
      },
      testDb.db
    )
    const result = normalizer.normalizeParsed(capture, {
      parserVersion: 'chatgpt@1',
      conversationId: 'race-conv',
      threadUrl: 'https://chatgpt.com/c/race-conv',
      messages: [
        {
          provider: 'chatgpt',
          role: 'user',
          providerMessageId: 'race-u',
          contentMarkdown: 'A race prompt',
          captureSource: 'wire_sse',
        },
        {
          provider: 'chatgpt',
          role: 'assistant',
          providerMessageId: 'race-a',
          contentMarkdown: 'Race answer',
          captureSource: 'wire_sse',
        },
      ],
    })

    expect(result.conversationId).toBe(active.id)
    expect(result.turnId).toBe(turn)
    const conversationCount = testDb.db.prepare('SELECT COUNT(*) AS n FROM conversations').get() as {
      n: number
    }
    expect(conversationCount.n).toBe(1)
    const queryCount = testDb.db.prepare('SELECT COUNT(*) AS n FROM queries').get() as { n: number }
    expect(queryCount.n).toBe(1)
  })

  it('resyncs legacy results when a reparse upgrades content, and delete clears both copies', () => {
    const capture = insertCapture(
      {
        provider: 'claude',
        url: 'https://claude.ai/api/completion',
        httpStatus: 200,
        status: 'raw',
      },
      testDb.db
    )
    const parsed: WireParseResult = {
      parserVersion: 'claude@1',
      conversationId: 'claude-conv',
      messages: [
        {
          provider: 'claude',
          role: 'assistant',
          providerMessageId: 'assistant-1',
          contentMarkdown: 'short',
          captureSource: 'wire_sse',
        },
      ],
    }

    const first = normalizer.normalizeParsed(capture, parsed)
    const turnId = first.turnId!
    const resultBefore = testDb.db.prepare(
      'SELECT content_text FROM provider_results WHERE query_id = ? AND provider = ?'
    ).get(turnId, 'claude') as { content_text: string }
    expect(resultBefore.content_text).toBe('short')

    normalizer.normalizeParsed(capture, {
      ...parsed,
      messages: [{ ...parsed.messages[0], contentMarkdown: 'a much longer upgraded answer' }],
    })

    const resultAfter = testDb.db.prepare(
      'SELECT content_text FROM provider_results WHERE query_id = ? AND provider = ?'
    ).get(turnId, 'claude') as { content_text: string }
    expect(resultAfter.content_text).toBe('a much longer upgraded answer')

    const message = listMessagesForTurn(turnId, testDb.db)[0]
    expect(deleteProviderMessage(message.id, testDb.db)).toBe(true)
    expect(listMessagesForTurn(turnId, testDb.db)).toHaveLength(0)
    const resultCount = testDb.db.prepare(
      'SELECT COUNT(*) AS n FROM provider_results WHERE query_id = ? AND provider = ?'
    ).get(turnId, 'claude') as { n: number }
    expect(resultCount.n).toBe(0)
  })

  it('creates a new turn for a genuinely repeated prompt after an answer exists', () => {
    const conversation = normalizer.resolveConversation({
      provider: 'claude',
      threadUrl: 'https://claude.ai/chat/repeat',
    })
    const firstTurn = normalizer.resolveTurn(conversation.conversationId, {
      prompt: 'continue',
      role: 'user',
      provider: 'claude',
    })
    normalizer.insertMessage({
      conversationId: conversation.conversationId,
      turnId: firstTurn,
      message: {
        provider: 'claude',
        role: 'assistant',
        contentMarkdown: 'first answer',
        captureSource: 'wire_sse',
      },
    })

    const secondTurn = normalizer.resolveTurn(conversation.conversationId, {
      prompt: 'continue',
      role: 'user',
      provider: 'claude',
    })
    expect(secondTurn).not.toBe(firstTurn)
  })

  it('ignores non-2xx captures but keeps the raw row', () => {
    const capture = insertCapture(
      {
        provider: 'chatgpt',
        url: 'https://chatgpt.com/backend-api/conversation',
        httpStatus: 429,
        responseBody: 'rate limited',
        status: 'raw',
      },
      testDb.db
    )

    const result = normalizer.normalizeParsed(capture, {
      messages: [{ provider: 'chatgpt', role: 'assistant', contentMarkdown: 'nope', captureSource: 'wire_sse' }],
    })

    expect(result.inserted).toBe(0)
    expect(getCapture(capture.id, testDb.db)?.status).toBe('ignored')
    expect(events.some((event) => event.type === 'error' && event.error === 'RATE_LIMITED')).toBe(true)
  })

  it('never inserts empty messages', () => {
    const conversation = normalizer.resolveConversation({
      provider: 'gemini',
      threadUrl: 'https://gemini.google.com/app/1',
    })
    const turnId = normalizer.resolveTurn(conversation.conversationId, {
      role: 'assistant',
      provider: 'gemini',
    })
    const result = normalizer.insertMessage({
      conversationId: conversation.conversationId,
      turnId,
      message: {
        provider: 'gemini',
        role: 'assistant',
        contentMarkdown: '   \n ',
        captureSource: 'clipboard',
      },
    })
    expect(result.inserted).toBe(false)
    expect(listMessagesForTurn(turnId, testDb.db)).toHaveLength(0)
  })
})
