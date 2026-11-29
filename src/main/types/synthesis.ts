import type { ProviderName } from './provider'

export type SynthesisExecutor = 'web' | 'local' | 'api'
export type SynthesisStrategy = 'single_pass' | 'map_reduce'
export type SynthesisMode = 'balanced' | 'concise' | 'critical'
export type SynthesisStatus = 'pending' | 'running' | 'completed' | 'failed'

export type SynthesisOutput = {
  consensus: string
  disagreements: string
  uniqueInsights: string
  finalAnswer: string
  uncertainties: string
  citationCoverage: number
  rawMarkdown: string
}

export type SynthesisSourceView = {
  label: string
  messageId: string
  provider: ProviderName
  threadUrl?: string
  charCount: number
}

export type SynthesisRunView = {
  id: string
  conversationId: string
  turnId: string
  synthesizerProvider?: string
  synthesizerModel?: string
  strategy: SynthesisStrategy
  mode?: SynthesisMode
  prompt?: string
  output?: string
  originalOutput?: string
  parsed?: SynthesisOutput
  sources: SynthesisSourceView[]
  status: SynthesisStatus
  error?: string
  createdAt: string
  completedAt?: string
  editedAt?: string
}

export type LabeledSource = {
  label: string
  provider: ProviderName
  messageId: string
  text: string
  threadUrl?: string
}

export type SynthesisEvent =
  | { type: 'status'; synthesisId: string; status: SynthesisStatus }
  | { type: 'completed'; synthesisId: string; output: SynthesisOutput }
  | { type: 'error'; synthesisId: string; error: string }
