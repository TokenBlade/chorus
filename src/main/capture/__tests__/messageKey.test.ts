import { describe, it, expect } from 'vitest'
import { messageKey, normalizeThreadUrl } from '../../types/capture'

describe('messageKey', () => {
  it('uses the design format when a provider message id exists', () => {
    const key = messageKey({
      provider: 'chatgpt',
      threadRef: 'conv-1',
      providerMessageId: 'msg-9',
      role: 'assistant',
      turnId: 'turn-1',
      contentHash: 'hash',
    })
    expect(key).toBe('chatgpt:conv-1:msg-9')
  })

  it('includes role and turn id for messages without a provider id', () => {
    const base = {
      provider: 'claude' as const,
      threadRef: 'thread-1',
      role: 'assistant' as const,
      contentHash: 'abc',
    }
    const first = messageKey({ ...base, turnId: 'turn-1' })
    const second = messageKey({ ...base, turnId: 'turn-2' })
    const sameTurn = messageKey({ ...base, turnId: 'turn-1' })

    expect(first).not.toBe(second)
    expect(first).toBe(sameTurn)
    expect(first).toContain(':turn-1:')
  })

  it('falls back to - for an empty thread reference', () => {
    const key = messageKey({
      provider: 'gemini',
      threadRef: '',
      role: 'assistant',
      turnId: 't',
      contentHash: 'h',
    })
    expect(key.startsWith('gemini:-:')).toBe(true)
  })
})

describe('normalizeThreadUrl', () => {
  it('strips query, hash and trailing slash and lowercases host', () => {
    expect(normalizeThreadUrl('https://ChatGPT.com/c/ABC/?model=4#x')).toBe('https://chatgpt.com/c/ABC')
  })

  it('handles invalid input and empty values', () => {
    expect(normalizeThreadUrl(null)).toBe('')
    expect(normalizeThreadUrl('not a url/')).toBe('not a url')
  })
})
