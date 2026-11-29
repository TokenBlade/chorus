import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { claudeAdapter, extractClaudePrompt } from '../adapters/claude'
import type { RawCapture } from '../../types/capture'

const FIXTURES = path.join(process.cwd(), 'src/main/capture/__tests__/fixtures/claude')

function fixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES, name), 'utf8')
}

function raw(overrides: Partial<RawCapture> = {}): RawCapture {
  return {
    id: 'capture-claude',
    provider: 'claude',
    url: 'https://claude.ai/api/organizations/org-1/chat_conversations/conv-claude-1/completion',
    method: 'POST',
    contentType: 'text/event-stream',
    httpStatus: 200,
    requestBody: JSON.stringify({ prompt: 'Say hi' }),
    responseBody: fixture('simple.sse.txt'),
    capturedAt: '2026-01-01T00:00:00.000Z',
    status: 'raw',
    ...overrides,
  }
}

describe('Claude wire adapter', () => {
  it('matches completion endpoints only', () => {
    const sse = 'text/event-stream'
    expect(
      claudeAdapter.match(
        new URL('https://claude.ai/api/organizations/o/chat_conversations/c/completion'),
        sse
      )
    ).toBe(1)
    expect(claudeAdapter.match(new URL('https://claude.ai/chat/c'), sse)).toBe(0)
    expect(claudeAdapter.match(new URL('https://claude.ai/api/organizations'), sse)).toBe(0)
    expect(
      claudeAdapter.match(
        new URL('https://claude.ai/api/organizations/o/chat_conversations/c'),
        'application/json',
        'GET'
      )
    ).toBe(0)
    expect(
      claudeAdapter.match(
        new URL('https://claude.ai/api/organizations/o/chat_conversations/c/completion'),
        'text/event-stream',
        'GET'
      )
    ).toBe(0)
    expect(claudeAdapter.match(new URL('https://chatgpt.com/backend-api/conversation'), sse)).toBe(0)
  })

  it('parses message_start/content_block_delta streams and the request prompt', () => {
    const result = claudeAdapter.parse(raw())
    const expected = JSON.parse(fixture('simple.expected.json'))

    expect(result.conversationId).toBe(expected.conversationId)
    expect(result.threadUrl).toBe(expected.threadUrl)
    expect(result.parserVersion).toBe('claude@1')
    expect(result.messages).toHaveLength(2)
    expect(result.messages[0]).toMatchObject({ role: 'user', contentMarkdown: 'Say hi' })
    expect(result.messages[1]).toMatchObject({
      role: 'assistant',
      providerMessageId: 'msg_01',
      contentMarkdown: 'Hello, world',
    })
    expect(result.messages[1].captureSource).toBe('wire_sse')
  })

  it('separates thinking deltas from answer text', () => {
    const result = claudeAdapter.parse(raw({ responseBody: fixture('thinking.sse.txt') }))
    const expected = JSON.parse(fixture('thinking.expected.json'))
    const assistant = result.messages.find((message) => message.role === 'assistant')
    expect(assistant?.contentMarkdown).toBe(expected.assistantText)
    expect(assistant?.thinkingText).toBe(expected.thinkingText)
  })

  it('extracts prompts from prompt / messages / completion shapes', () => {
    expect(extractClaudePrompt(JSON.stringify({ prompt: 'direct' }))).toBe('direct')
    expect(
      extractClaudePrompt(
        JSON.stringify({
          messages: [
            { role: 'user', content: 'first' },
            { role: 'assistant', content: 'reply' },
            { role: 'user', content: [{ type: 'text', text: 'latest question' }] },
          ],
        })
      )
    ).toBe('latest question')
    expect(extractClaudePrompt(JSON.stringify({ completion: { prompt: 'nested' } }))).toBe('nested')
    expect(extractClaudePrompt('not json')).toBeUndefined()
  })

  it('returns parse_failed when no assistant text arrives', () => {
    const result = claudeAdapter.parse(
      raw({
        responseBody: [
          'event: message_start',
          'data: {"type":"message_start","message":{"id":"msg_x"}}',
          '',
          'event: error',
          'data: {"type":"error","error":{"message":"overloaded"}}',
          '',
        ].join('\n'),
      })
    )
    expect(result.status).toBe('parse_failed')
    expect(result.error).toBe('PROVIDER_ERROR')
    expect(result.messages).toHaveLength(0)
  })

  it('does not fabricate a user message when the request body has no prompt', () => {
    const result = claudeAdapter.parse(raw({ requestBody: undefined }))
    expect(result.messages.map((message) => message.role)).toEqual(['assistant'])
  })
})
