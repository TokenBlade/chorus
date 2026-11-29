import type { ProviderName } from '../types/provider'
import type { ProviderWireAdapter, WireMatch } from './adapters/types'

const HOST_PROVIDERS: Array<{ hosts: string[]; provider: ProviderName }> = [
  { hosts: ['chatgpt.com', 'www.chatgpt.com', 'chat.openai.com'], provider: 'chatgpt' },
  { hosts: ['claude.ai', 'www.claude.ai'], provider: 'claude' },
  { hosts: ['gemini.google.com'], provider: 'gemini' },
  { hosts: ['chat.deepseek.com', 'deepseek.com', 'www.deepseek.com'], provider: 'deepseek' },
  { hosts: ['kimi.com', 'www.kimi.com', 'kimi.moonshot.cn', 'moonshot.cn', 'www.moonshot.cn'], provider: 'moonshot' },
  { hosts: ['chat.z.ai', 'z.ai', 'www.z.ai'], provider: 'zai' },
]

export function providerForUrl(rawUrl: string): ProviderName | null {
  let host: string
  try {
    host = new URL(rawUrl).hostname.toLowerCase()
  } catch {
    return null
  }
  for (const entry of HOST_PROVIDERS) {
    if (entry.hosts.includes(host)) return entry.provider
  }
  if (host.endsWith('.chatgpt.com')) return 'chatgpt'
  if (host.endsWith('.claude.ai')) return 'claude'
  return null
}

/**
 * Ranks provider wire adapters by their own match score. Adapters must match on
 * host + path; a generic "any JSON" fallback is deliberately impossible.
 */
export class ProviderWireRegistry {
  constructor(private readonly adapters: ProviderWireAdapter[] = []) {}

  matchResponse(url: URL, contentType?: string, method?: string): WireMatch | null {
    let best: WireMatch | null = null
    for (const adapter of this.adapters) {
      let score = 0
      try {
        score = adapter.match(url, contentType, method)
      } catch (err) {
        console.warn(`[CaptureRegistry] ${adapter.provider} match() failed:`, err)
        continue
      }
      if (score > 0 && (!best || score > best.score)) {
        best = { adapter, score }
      }
    }
    return best
  }

  matchWebSocket(url: URL): WireMatch | null {
    let best: WireMatch | null = null
    for (const adapter of this.adapters) {
      if (!adapter.matchWebSocket) continue
      let score = 0
      try {
        score = adapter.matchWebSocket(url)
      } catch (err) {
        console.warn(`[CaptureRegistry] ${adapter.provider} matchWebSocket() failed:`, err)
        continue
      }
      if (score > 0 && (!best || score > best.score)) {
        best = { adapter, score }
      }
    }
    return best
  }

  providerForUrl(url: string): ProviderName | null {
    return providerForUrl(url)
  }

  list(): ProviderWireAdapter[] {
    return [...this.adapters]
  }

  findByProvider(provider: ProviderName): ProviderWireAdapter | null {
    return this.adapters.find((adapter) => adapter.provider === provider) ?? null
  }
}
