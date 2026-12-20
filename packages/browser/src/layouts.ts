import type { Site } from './acceptance.ts'

export interface Layout {
  home: string
  thread: string
  input: string
  send: string
  stop: string
  blocked: string
  root: string
  // Relative to root. Match even rows missing their ID so callers can reject them.
  user: string
  assistant: string
  messageAttribute: string
  // Relative to a user row (question) or an assistant row (body, done).
  question: string
  body: string
  done: string
}

// Offline contracts derived from V1 controls and response containers. Stable
// IDs and per-row end signals are replay assumptions, unverified on live sites.
export const layouts: Record<Site, Layout> = {
  ChatGPT: {
    home: '/',
    thread: '/c/',
    input: '#prompt-textarea',
    send: 'button:is([data-testid="send-button"], [aria-label="Send prompt"])',
    stop: 'button:is([data-testid="stop-button"], [aria-label="Stop generating"])',
    blocked: '[role="dialog"][aria-label="Verification required"]',
    root: 'main #thread',
    user: '[data-message-author-role="user"]',
    assistant: '[data-message-author-role="assistant"]',
    messageAttribute: 'data-message-id',
    question: '.whitespace-pre-wrap',
    body: '.markdown',
    done: 'button:is([data-testid="regenerate-turn-action-button"], [aria-label="Regenerate"])'
  },
  Claude: {
    home: '/new',
    thread: '/chat/',
    input: 'fieldset [contenteditable="true"]',
    send: 'fieldset button[aria-label="Send message" i]',
    stop: 'button[aria-label="Stop response" i]',
    blocked: '[role="alertdialog"][aria-label="Verify your account"]',
    root: 'main [role="log"]',
    user: '[data-testid="user-message"]',
    assistant: '[data-testid="assistant-message"]',
    messageAttribute: 'data-uuid',
    question: '.user-message-content',
    body: ':is([data-testid="chat-message-content"], .font-claude-message)',
    done: '[data-is-streaming="false"]'
  },
  Gemini: {
    home: '/app',
    thread: '/app/',
    input: 'rich-textarea :is(.ql-editor[contenteditable="true"], textarea)',
    send: 'button:is(.send-button, [aria-label="Send message"])',
    stop: 'button:is([aria-label="Stop response"], [aria-label="Stop generating"])',
    blocked: 'form[aria-label="Verify your identity"]',
    root: 'main chat-history',
    user: 'user-query',
    assistant: 'model-response',
    messageAttribute: 'id',
    question: '.query-text',
    body: ':is(message-content, .model-response-text)',
    done: 'button:is([aria-label="Regenerate response"], [aria-label="Regenerate"])'
  }
}
