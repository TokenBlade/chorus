import type { ProviderName } from './provider'
import type { SynthesisExecutor, SynthesisMode } from './synthesis'

export type CaptureMode = 'auto+manual' | 'manual'

export type AppSettings = {
  captureMode: CaptureMode
  hotkey: string
  rawRetentionDays: number
  maxBodyBytes: number
  bodyReadTimeoutMs: number
  syncProviderResults: boolean
  anonymizeSources: boolean
  synthesis: {
    executor: SynthesisExecutor
    synthesizerProvider: ProviderName
    mode: SynthesisMode
    localEndpoint: string
    localModel: string
    maxInputTokens: number
    keepSynthesisTab: boolean
  }
}

export const DEFAULT_SETTINGS: AppSettings = {
  captureMode: 'auto+manual',
  hotkey: 'CommandOrControl+Shift+9',
  rawRetentionDays: 30,
  maxBodyBytes: 2 * 1024 * 1024,
  bodyReadTimeoutMs: 600_000,
  syncProviderResults: true,
  anonymizeSources: true,
  synthesis: {
    executor: 'web',
    synthesizerProvider: 'claude',
    mode: 'balanced',
    localEndpoint: 'http://127.0.0.1:11434',
    localModel: 'llama3.1',
    maxInputTokens: 120_000,
    keepSynthesisTab: true,
  },
}
