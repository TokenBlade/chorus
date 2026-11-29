import type { RawCapture, WireParseResult } from '../../types/capture'
import type { ProviderName } from '../../types/provider'

export interface WireMatch {
  adapter: ProviderWireAdapter
  score: number
}

export interface ProviderWireAdapter {
  provider: ProviderName
  /** Parser version recorded on captures, e.g. "chatgpt@1". */
  parserVersion: string
  /** 0 = no match, 1 = definite match. Used to rank candidate endpoints. */
  match(url: URL, contentType?: string, method?: string): number
  matchWebSocket?(url: URL): number
  parse(raw: RawCapture): WireParseResult
}
