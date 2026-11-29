export type CaptureLifecycle =
  | 'capturing'
  | 'captured'
  | 'manual'
  | 'parse_failed'
  | 'missing'
  | 'waiting'

export type CaptureSlot = {
  provider: string
  status: CaptureLifecycle
  messageId?: string
  charCount?: number
  capturedAt?: string
  captureSource?: string
  threadUrl?: string
  error?: string
}

export type CaptureTurnView = {
  turnId: string
  conversationId?: string
  prompt: string
  createdAt: string
  slots: CaptureSlot[]
}

export type CaptureEvent =
  | { type: 'message'; message: { id: string; provider: string; turnId?: string; contentMarkdown: string } }
  | { type: 'status'; provider: string; status: CaptureLifecycle; turnId?: string; threadUrl?: string }
  | { type: 'error'; provider: string; error: string }
