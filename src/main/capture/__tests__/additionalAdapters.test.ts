import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { deepseekAdapter } from '../adapters/deepseek'
import { kimiAdapter } from '../adapters/kimi'
import { zaiAdapter } from '../adapters/zai'
import type { RawCapture } from '../../types/capture'

const FIXTURES = path.join(process.cwd(), 'src/main/capture/__tests__/fixtures')
const sse = 'text/event-stream'

function fixture(folder: string, name: string): string {
  return fs.readFileSync(path.join(FIXTURES, folder, name), 'utf8')
}

function raw(overrides: Partial<RawCapture>): RawCapture {
  return {
    id: 'c',
    provider: 'deepseek',
    url: 'https://example.test/',
    capturedAt: '2026-01-01T00:00:00.000Z',
    status: 'raw',
    ...overrides,
  }
}

describe('DeepSeek adapter', () => {
  const expected = JSON.parse(fixture('deepseek', 'simple.expected.json'))
  const capture = raw({
    provider: 'deepseek',
    url: 'https://chat.deepseek.com/api/v0/chat/completion',
    requestBody: JSON.stringify({ prompt: expected.prompt, chat_session_id: expected.conversationId }),
    responseBody: fixture('deepseek', 'simple.sse.txt'),
  })

  it('matches only the POST completion SSE endpoint', () => {
    expect(deepseekAdapter.match(new URL(capture.url), sse, 'POST')).toBe(1)
    expect(deepseekAdapter.match(new URL(capture.url), sse, 'GET')).toBe(0)
    expect(deepseekAdapter.match(new URL(capture.url), 'application/json', 'POST')).toBe(0)
    expect(deepseekAdapter.match(new URL('https://chat.deepseek.com/api/v0/chat/history'), sse, 'POST')).toBe(0)
  })

  it('parses v-frames, status frame, thinking and conversation id', () => {
    const result = deepseekAdapter.parse(capture)
    expect(result.conversationId).toBe(expected.conversationId)
    expect(result.messages[0]).toMatchObject({ role: 'user', contentMarkdown: expected.prompt })
    expect(result.messages[1]).toMatchObject({
      role: 'assistant',
      contentMarkdown: expected.assistantText,
    })
    expect(result.messages[1].threadUrl).toContain(expected.conversationId)
  })

  it('marks streams without content as parse_failed', () => {
    const result = deepseekAdapter.parse(raw({ ...capture, responseBody: 'data: {"p":"response/status","v":"FINISHED"}\n\n' }))
    expect(result.status).toBe('parse_failed')
    expect(result.messages).toHaveLength(0)
  })

  it('never concatenates status/session metadata frames into the answer', () => {
    const body = [
      'data: {"p":"response/status","v":"STREAMING"}',
      '',
      'data: {"p":"response/content","v":"Hello"}',
      '',
      'data: {"p":"response/chat_session_id","v":"ds-9"}',
      '',
      'data: {"p":"response/status","v":"FINISHED"}',
      '',
    ].join('\n')
    const result = deepseekAdapter.parse(raw({ ...capture, responseBody: body }))
    expect(result.messages[1].contentMarkdown).toBe('Hello')
    expect(result.conversationId).toBe('ds-9')
  })
})

describe('Kimi (Moonshot) adapter', () => {
  const expected = JSON.parse(fixture('kimi', 'simple.expected.json'))
  const capture = raw({
    provider: 'moonshot',
    url: 'https://kimi.com/api/chat/k-1/completion/stream',
    requestBody: JSON.stringify({ prompt: expected.prompt, chat_id: expected.conversationId }),
    responseBody: fixture('kimi', 'simple.sse.txt'),
  })

  it('matches the Kimi chat stream endpoint', () => {
    expect(kimiAdapter.match(new URL(capture.url), sse, 'POST')).toBe(1)
    expect(kimiAdapter.match(new URL(capture.url), sse, 'GET')).toBe(0)
    expect(kimiAdapter.match(new URL(capture.url), 'application/json', 'POST')).toBe(0)
    expect(kimiAdapter.match(new URL('https://kimi.com/chat/k-1'), sse, 'POST')).toBe(0)
  })

  it('concatenates cmpl chunks and stops at all_done', () => {
    const result = kimiAdapter.parse(capture)
    expect(result.conversationId).toBe(expected.conversationId)
    expect(result.messages[1]).toMatchObject({
      role: 'assistant',
      contentMarkdown: expected.assistantText,
    })
    expect(result.messages[1].threadUrl).toContain(expected.conversationId)
  })

  it('handles cumulative frames without duplicating text', () => {
    const body = [
      'data: {"event":"cmpl","text":"Hello"}',
      '',
      'data: {"event":"cmpl","text":"Hello world"}',
      '',
      'data: {"event":"all_done"}',
      '',
    ].join('\n')
    const result = kimiAdapter.parse(raw({ ...capture, responseBody: body }))
    expect(result.messages[1].contentMarkdown).toBe('Hello world')
  })
})

describe('Z.AI adapter', () => {
  const expected = JSON.parse(fixture('zai', 'simple.expected.json'))
  const capture = raw({
    provider: 'zai',
    url: 'https://chat.z.ai/api/chat/completions',
    requestBody: JSON.stringify({ prompt: expected.prompt, chat_id: expected.conversationId }),
    responseBody: fixture('zai', 'simple.sse.txt'),
  })

  it('matches chat.z.ai POST SSE only', () => {
    expect(zaiAdapter.match(new URL(capture.url), sse, 'POST')).toBe(1)
    expect(zaiAdapter.match(new URL(capture.url), sse, 'GET')).toBe(0)
    expect(zaiAdapter.match(new URL(capture.url), 'application/json', 'POST')).toBe(0)
    expect(zaiAdapter.match(new URL('https://chat.z.ai/'), sse, 'POST')).toBe(0)
  })

  it('parses OpenAI-compatible delta chunks', () => {
    const result = zaiAdapter.parse(capture)
    expect(result.conversationId).toBe(expected.conversationId)
    expect(result.messages[1]).toMatchObject({
      role: 'assistant',
      contentMarkdown: expected.assistantText,
    })
  })

  it('marks streams without content as parse_failed', () => {
    const result = zaiAdapter.parse(raw({ ...capture, responseBody: 'data: {"type":"done"}\n\n' }))
    expect(result.status).toBe('parse_failed')
  })

  it('does not fabricate a conversation id from a static URL segment', () => {
    const result = zaiAdapter.parse(
      raw({
        ...capture,
        requestBody: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
      })
    )
    expect(result.conversationId).toBeUndefined()
    expect(result.messages[1].threadUrl).toBeUndefined()
  })
})
