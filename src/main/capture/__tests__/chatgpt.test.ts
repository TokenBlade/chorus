import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { chatgptAdapter } from '../adapters/chatgpt'
import type { RawCapture } from '../../types/capture'

const FIXTURES = path.join(process.cwd(), 'src/main/capture/__tests__/fixtures/chatgpt')

function fixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES, name), 'utf8')
}

function raw(overrides: Partial<RawCapture> = {}): RawCapture {
  return {
    id: 'capture-1',
    provider: 'chatgpt',
    url: 'https://chatgpt.com/backend-api/conversation',
    method: 'POST',
    contentType: 'text/event-stream',
    httpStatus: 200,
    responseBody: fixture('simple.sse.txt'),
    capturedAt: '2026-01-01T00:00:00.000Z',
    status: 'raw',
    ...overrides,
  }
}

describe('ChatGPT wire adapter', () => {
  it('matches the conversation endpoint only', () => {
    const sse = 'text/event-stream; charset=utf-8'
    expect(chatgptAdapter.match(new URL('https://chatgpt.com/backend-api/conversation'), sse)).toBe(1)
    expect(chatgptAdapter.match(new URL('https://chat.openai.com/backend-api/conversation'), sse)).toBe(1)
    // History GETs and JSON responses are not wire captures.
    expect(chatgptAdapter.match(new URL('https://chatgpt.com/backend-api/conversation/123'), 'application/json')).toBe(0)
    expect(chatgptAdapter.match(new URL('https://chatgpt.com/backend-api/conversation'), 'application/json', 'POST')).toBe(1)
    expect(chatgptAdapter.match(new URL('https://chatgpt.com/backend-api/conversation'), 'application/json', 'GET')).toBe(0)
    expect(chatgptAdapter.match(new URL('https://chatgpt.com/backend-api/models'), sse)).toBe(0)
    expect(chatgptAdapter.match(new URL('https://claude.ai/api/completion'), sse)).toBe(0)
  })

  it('parses user + assistant messages, keeping the longest delta text', () => {
    const result = chatgptAdapter.parse(raw())
    const expected = JSON.parse(fixture('simple.expected.json'))

    expect(result.status).toBeUndefined()
    expect(result.conversationId).toBe(expected.conversationId)
    expect(result.threadUrl).toBe(expected.threadUrl)
    expect(result.parserVersion).toBe('chatgpt@1')
    expect(result.messages.map((message) => message.role)).toEqual(['user', 'assistant'])
    expect(result.messages[0].contentMarkdown).toBe('What is 2+2?')
    expect(result.messages[1].contentMarkdown).toBe('2 + 2 equals 4.')
    expect(result.messages[1].providerMessageId).toBe('asst-1')
    expect(result.messages[1].captureSource).toBe('wire_sse')
    expect(result.messages[1].createdAt).toBe('2024-11-07T17:20:01.000Z')
  })

  it('marks streams without messages as parse_failed but keeps the conversation id', () => {
    const result = chatgptAdapter.parse(raw({ responseBody: fixture('error.sse.txt') }))
    expect(result.status).toBe('parse_failed')
    expect(result.error).toBe('NO_MESSAGES')
    expect(result.conversationId).toBe('conv-err')
    expect(result.messages).toHaveLength(0)
  })

  it('accepts a plain JSON body as well as SSE', () => {
    const body = JSON.stringify({
      conversation_id: 'conv-json',
      message: {
        id: 'a-json',
        author: { role: 'assistant' },
        content: { parts: ['JSON answer'] },
      },
    })
    const result = chatgptAdapter.parse(raw({ responseBody: body }))
    expect(result.messages).toHaveLength(1)
    expect(result.messages[0].contentMarkdown).toBe('JSON answer')
  })

  it('skips tool recipients and system messages', () => {
    const body = [
      'data: {"conversation_id":"c1","message":{"id":"u1","author":{"role":"user"},"content":{"parts":["hi"]}}}',
      '',
      'data: {"conversation_id":"c1","message":{"id":"t1","author":{"role":"assistant"},"recipient":"python","content":{"parts":["tool output"]}}}',
      '',
      'data: {"conversation_id":"c1","message":{"id":"a1","author":{"role":"assistant"},"recipient":"all","content":{"parts":["answer"]}}}',
      '',
      'data: [DONE]',
      '',
    ].join('\n')
    const result = chatgptAdapter.parse(raw({ responseBody: body }))
    expect(result.messages.map((message) => message.providerMessageId)).toEqual(['u1', 'a1'])
  })

  it('returns parse_failed for invalid JSON bodies', () => {
    const result = chatgptAdapter.parse(raw({ responseBody: '{not json' }))
    expect(result.status).toBe('parse_failed')
    expect(result.error).toBe('INVALID_JSON')
  })
})
