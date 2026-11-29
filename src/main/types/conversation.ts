import type { ProviderName } from './provider'

export type ConversationOrigin = 'chorus' | 'captured' | 'synthesis'

export type ConversationRecord = {
  id: string
  title: string
  origin?: ConversationOrigin
  createdAt: string
  updatedAt: string
}

export type ConversationProviderThread = {
  id: string
  conversationId: string
  provider: ProviderName
  threadUrl: string | null
  providerConversationId?: string
  lastSeenAt?: string
}
