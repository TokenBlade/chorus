import { describe, it, expect } from 'vitest'
import type { Page } from 'playwright'
import { createChatGPTAdapter } from '../chatgptAdapter'
import { createClaudeAdapter } from '../claudeAdapter'
import { createGeminiAdapter } from '../geminiAdapter'
import { createDeepSeekAdapter } from '../deepseekAdapter'
import { createMoonshotAdapter } from '../moonshotAdapter'
import { createZaiAdapter } from '../zaiAdapter'

const factories = [
  ['chatgpt', createChatGPTAdapter],
  ['claude', createClaudeAdapter],
  ['gemini', createGeminiAdapter],
  ['deepseek', createDeepSeekAdapter],
  ['moonshot', createMoonshotAdapter],
  ['zai', createZaiAdapter],
] as const

describe('adapter page resolver injection', () => {
  it.each(factories)('%s factory is lazy and defaults to the provider tab', (provider, factory) => {
    // Creating an adapter must not resolve the page yet (the tab may not exist).
    const adapter = factory()
    expect(adapter.provider).toBe(provider)
  })

  it.each(factories)('%s resolves the injected page lazily on first use', async (provider, factory) => {
    const fakePage = { url: () => `https://example.test/${provider}`, isClosed: () => false } as unknown as Page
    let calls = 0
    const adapter = factory(() => {
      calls++
      return fakePage
    })
    expect(adapter.provider).toBe(provider)
    expect(calls).toBe(0)
    // The fake lacks locators, so navigation throws — but only after the
    // injected resolver was actually consulted.
    await adapter.navigateToThread('https://example.test/thread').catch(() => {})
    expect(calls).toBeGreaterThan(0)
  })
})
