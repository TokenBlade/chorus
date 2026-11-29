import { describe, it, expect } from 'vitest'
import { providerForUrl, ProviderWireRegistry } from '../registry'
import type { ProviderWireAdapter } from '../adapters/types'

function adapter(provider: ProviderWireAdapter['provider'], score: number): ProviderWireAdapter {
  return {
    provider,
    parserVersion: `${provider}@test`,
    match: () => score,
    parse: () => ({ messages: [] }),
  }
}

describe('providerForUrl', () => {
  it.each([
    ['https://chatgpt.com/c/1', 'chatgpt'],
    ['https://chat.openai.com/', 'chatgpt'],
    ['https://claude.ai/chat/1', 'claude'],
    ['https://gemini.google.com/app/1', 'gemini'],
    ['https://chat.deepseek.com/a/chat/s/1', 'deepseek'],
    ['https://kimi.com/chat/1', 'moonshot'],
    ['https://www.kimi.com/chat/1', 'moonshot'],
    ['https://chat.z.ai/c/1', 'zai'],
  ])('maps %s to %s', (url, provider) => {
    expect(providerForUrl(url)).toBe(provider)
  })

  it('returns null for unknown or malformed URLs', () => {
    expect(providerForUrl('https://example.com')).toBeNull()
    expect(providerForUrl('not a url')).toBeNull()
  })
})

describe('ProviderWireRegistry', () => {
  it('picks the highest scoring adapter', () => {
    const registry = new ProviderWireRegistry([adapter('chatgpt', 0.5), adapter('claude', 1)])
    const match = registry.matchResponse(new URL('https://claude.ai/api/completion'), 'text/event-stream')
    expect(match?.adapter.provider).toBe('claude')
    expect(match?.score).toBe(1)
  })

  it('returns null when nothing matches', () => {
    const registry = new ProviderWireRegistry([adapter('chatgpt', 0)])
    expect(registry.matchResponse(new URL('https://chatgpt.com/'))).toBeNull()
  })

  it('supports websocket matching when an adapter opts in', () => {
    const wsAdapter: ProviderWireAdapter = {
      provider: 'zai',
      parserVersion: 'zai@test',
      match: () => 0,
      matchWebSocket: () => 1,
      parse: () => ({ messages: [] }),
    }
    const registry = new ProviderWireRegistry([wsAdapter])
    expect(registry.matchWebSocket(new URL('wss://chat.z.ai/ws'))?.adapter.provider).toBe('zai')
  })

  it('treats a throwing adapter as non-matching', () => {
    const broken: ProviderWireAdapter = {
      provider: 'gemini',
      parserVersion: 'gemini@test',
      match: () => {
        throw new Error('boom')
      },
      parse: () => ({ messages: [] }),
    }
    const registry = new ProviderWireRegistry([broken])
    expect(registry.matchResponse(new URL('https://gemini.google.com/'))).toBeNull()
  })
})
