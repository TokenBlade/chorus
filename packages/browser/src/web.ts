import { createHash } from 'node:crypto'
import type { Page } from 'playwright'
import type { Site } from './acceptance.ts'
import { siteAdapter, type Reader } from './adapter.ts'
import type { Journal } from './journal.ts'
import { layouts, type Layout } from './layouts.ts'
import { extract } from './markdown.ts'

// These selectors describe the interactive website, separately from the
// replay contracts. End signals must belong to the last answer, not the page.
interface Website extends Layout {
  account: string
  scope: string
}
const common = {
  blocked: '[aria-modal=true], iframe[src*="captcha"]:not([hidden]), [data-testid="login-button"]',
  stop: 'button:is([data-testid="stop-button"], [aria-label*="Stop" i], [aria-label*="停止"])',
  done: 'button:is([aria-label*="Copy" i], [aria-label*="复制"], [aria-label*="赞"], [aria-label*="Good response" i])'
}
export const websites: Record<Site, Website> = {
  ChatGPT: {
    ...layouts.ChatGPT, ...common,
    root: 'main',
    account: '[data-testid="accounts-profile-button"],[data-testid="profile-button"],button[aria-label*="profile menu" i],button[aria-label*="个人资料"]',
    input: ':is(#prompt-textarea,main [role="textbox"][contenteditable="true"]):visible',
    send: 'button:is([data-testid="send-button"],[aria-label="Send prompt"],[aria-label="发送提示"]):visible',
    scope: 'article,section[data-turn], [data-testid^="conversation-turn-"]',
    done: '[data-testid="copy-turn-action-button"],[data-testid="good-response-turn-action-button"],[data-testid="regenerate-turn-action-button"]',
    question: '.whitespace-pre-wrap'
  },
  Claude: {
    ...layouts.Claude, ...common,
    root: 'main[data-testid="chat-column"],main:has([data-testid="chat-input"])',
    account: '[data-testid="user-menu-button"],[data-testid="user-menu"],[data-testid="account-menu-button"],button[aria-label*="account" i]',
    input: 'div[contenteditable="true"]:is(.ProseMirror,[data-testid="chat-input"]):visible',
    send: 'button:is([aria-label="Send message" i],[aria-label="发送消息"],[data-testid="send-button"]):visible',
    assistant: '[data-is-streaming], [data-testid="assistant-message"]',
    scope: '[data-is-streaming],[data-testid="assistant-message"]',
    body: '.standard-markdown, .font-claude-response, .font-claude-message, [data-testid="chat-message-content"]',
    done: '[data-is-streaming="false"],button[data-testid="action-bar-copy"]'
  },
  Gemini: {
    ...layouts.Gemini, ...common,
    root: 'chat-window,main',
    account: 'a[href*="accounts.google.com/SignOutOptions"],[aria-label*="Google Account" i],[aria-label*="Google 账号"],[aria-label*="Google 帐号"]',
    input: ':is(rich-textarea [contenteditable="true"], main [role="textbox"][contenteditable="true"]):visible',
    send: 'button:is(.send-button,[aria-label="Send message" i],[aria-label="发送消息"]):visible',
    user: 'user-query,section[data-test-id="user-query"]',
    assistant: 'model-response,section[data-test-id="model-response"]',
    scope: 'model-response,section[data-test-id="model-response"]',
    done: '[data-testid="chat-response-action-bar"],button[data-test-id="copy-button"],button[data-test-id="thumb-up-button"],button[aria-label="Copy response"]',
    question: '[data-testid="user-prompt-content"],.query-text, .query-text-line',
    body: 'section[data-test-id="model-response"] > div:first-child, .model-response-text .markdown, message-content'
  }
}

// Executed on a Chorus-owned page. Never inspect the sidebar or return
// page HTML. Clone the selected answer in the same read as its identity.
function inspect({ layout: l, capture }: { layout: Website, capture: boolean }) {
  const visible = (node: Element) => node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility !== 'hidden'
  const roots = Array.from(document.querySelectorAll(l.root)).filter(visible)
  const inner = roots.filter(root => !roots.some(other => other !== root && root.contains(other)))
  const root = inner[0]
  const rows = Array.from(root?.querySelectorAll(l.user + ',' + l.assistant) ?? [])
    .filter(row => !row.parentElement?.closest(l.user + ',' + l.assistant) && visible(row))
  const parts = rows.map((row, i) => {
    const user = row.matches(l.user)
    const matches = Array.from(row.querySelectorAll(user ? l.question : l.body))
    const outer = matches.filter(el => !matches.some(other => other !== el && other.contains(el)))
    const text = (node: Element) => (node as HTMLElement).innerText?.trim() ?? node.textContent.trim()
    const question = user ? (outer.length ? outer.map(text).join('\n') : text(row)) : null
    const body = user ? null : outer.length === 1 ? outer[0]! : null
    const scope = row.closest(l.scope) ?? row
    const done = !user && !scope.matches('[data-is-streaming="true"]') &&
      (scope.matches(l.done) || Array.from(scope.querySelectorAll(l.done)).some(el => !el.closest('pre,code')))
    return { user, body, question, done, key: [i, row.getAttribute(l.messageAttribute), question ?? body?.textContent] }
  })
  const last = parts.at(-1)
  const body = last?.body
  const busy = Array.from(document.querySelectorAll(l.stop)).some(visible)
  const done = !!last?.done && !busy && !!body
  const blocked = Array.from(document.querySelectorAll(l.blocked)).some(visible)
  const view = {
    url: location.href, blocked, busy, done, size: body?.textContent.length ?? 0,
    invalid: inner.length > 1 || (!root && location.pathname !== l.home) ||
      parts.some((p, i) => p.user !== (i % 2 === 0) || (p.user && !p.question) ||
        (!p.user && i < parts.length - 1 && !p.body)),
    question: (last?.user ? last : parts.at(-2))?.question ?? null,
    keys: parts.map(p => p.key)
  }
  return { view, clone: capture && done ? body!.cloneNode(true) as Element : null }
}

export function reader(layout: Website): Reader {
  return async (page, capture) => {
    const snapshot = await page.evaluateHandle(inspect, { layout, capture })
    try {
      const { keys, ...view } = await snapshot.evaluate(s => s.view)
      // Position plus content catches edits even on sites lacking persistent
      // IDs. Never report these local fingerprints as native provider IDs.
      const ids = keys.map(key => 'local-' + createHash('sha256')
        .update(JSON.stringify([view.url, key])).digest('hex'))
      if (!capture) return { ...view, ids }
      const node = await snapshot.getProperty('clone')
      try {
        const element = node.asElement()
        if (!element) return { ...view, ids }
        const part = await element.evaluate(extract, undefined)
        return { ...view, ids, part }
      } finally { await node.dispose() }
    } finally { await snapshot.dispose() }
  }
}

export const origins = {
  ChatGPT: 'https://chatgpt.com',
  Claude: 'https://claude.ai',
  Gemini: 'https://gemini.google.com'
} as const

export function websiteAdapter(service: Site, journal: Journal, open: () => Promise<Page>) {
  const layout = websites[service]
  const origin = origins[service]
  return siteAdapter({
    service, origin, layout, open,
    read: reader(layout),
    async checkAccount(page) {
      if (new URL(page.url()).origin !== origin) return false
      try {
        await Promise.all([
          page.locator(layout.input).first().waitFor({ timeout: 12000 }),
          page.locator(layout.account).first().waitFor({ state: 'attached', timeout: 12000 })
        ])
        if (page.url() !== origin + layout.home) {
          await page.locator(layout.assistant).first().waitFor({ timeout: 12000 })
        }
        return new URL(page.url()).origin === origin
      } catch { return false }
    }
  }, journal)
}
