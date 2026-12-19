import { chromium, type BrowserContext, type Page } from 'playwright'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Evidence, Request } from '../../core/src/contracts.ts'
import { extract } from './markdown.ts'

const layouts = {
  A: { input: 'form textarea', send: 'form button', row: 'article', question: 'blockquote', reply: '.reply' },
  B: { input: 'aside [contenteditable]', send: 'aside button', row: 'li', question: 'header span', reply: 'section output' }
}
const failed = (reason: string, known = false): Evidence => ({
  received: known ? 'yes' : 'unknown', generated: 'unknown', collected: 'no', reason
})

// The test transport is deliberately incapable of accepting a public origin
// or an existing user profile. A single context owns all its tabs and locks.
export class LocalChrome implements Browser {
  private readonly pages = new Map<string, Page>()
  private readonly submitted = new Set<string>()
  private readonly context: BrowserContext
  readonly directory: string
  private readonly origin: string

  private constructor(context: BrowserContext, directory: string, origin: string) {
    this.context = context
    this.directory = directory
    this.origin = origin
  }

  static async open(origin: string) {
    const url = new URL(origin)
    if (origin !== url.origin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port)
      throw new Error('Only a local test origin is allowed')
    const directory = await mkdtemp(join(tmpdir(), 'chorus-browser-'))
    let context: BrowserContext | undefined
    try {
      context = await chromium.launchPersistentContext(join(directory, 'chrome'), {
        channel: 'chrome', headless: true, serviceWorkers: 'block',
        env: { HOME: directory, TMPDIR: directory, PATH: process.env.PATH ?? '' }
      })
      await context.route('**/*', route => new URL(route.request().url()).origin === origin
        ? route.continue() : route.abort())
      await context.routeWebSocket('**/*', socket => socket.close())
      return new LocalChrome(context, directory, origin)
    } catch (error) {
      await context?.close()
      await rm(directory, { recursive: true, force: true, maxRetries: 3 })
      throw error
    }
  }

  async close() {
    try {
      await this.context.close()
    } finally {
      await rm(this.directory, { recursive: true, force: true, maxRetries: 3 })
    }
  }

  async closeTab(thread: string) {
    await this.pages.get(thread)?.close()
  }

  async execute(request: Request): Promise<Evidence> {
    const { service, thread, question, operation, deadline } = request
    if ((service !== 'A' && service !== 'B') ||
        ![thread, request.request].every(s => /^[a-f0-9-]{36}$/.test(s))) return failed('invalid-target')
    const layout = layouts[service]
    const params = new URLSearchParams({ service, thread, request: request.request })
    const url = this.origin + '/chat?' + params
    let page = this.pages.get(thread)
    let received = false
    const remaining = () => {
      const ms = deadline - Date.now()
      if (ms <= 0) throw new Error('deadline')
      return ms
    }
    try {
      remaining()
      if (operation === 'send') {
        if (this.submitted.has(request.request)) return failed('duplicate')
        this.submitted.add(request.request)
        if (!page || page.isClosed()) {
          page = await this.context.newPage()
          this.pages.set(thread, page)
        }
        await page.goto(url, { timeout: remaining(), waitUntil: 'domcontentloaded' })
        if (page.url() !== url || await page.locator(`main[data-service="${service}"][data-thread="${thread}"]`).count() !== 1)
          return failed('wrong-thread')
        await page.locator(layout.input).fill(question, { timeout: remaining() })
        await page.locator(layout.send).click({ timeout: remaining() })
      }
      if (page?.isClosed()) return failed('closed')
      if (!page || page.url() !== url) return failed('unavailable')
      const row = page.locator(`${layout.row}[data-request="${request.request}"]`)
      await row.waitFor({ timeout: remaining() })
      let continued = false
      for (;;) {
        remaining()
        if (page.url() !== url || await row.count() !== 1 ||
            await row.getAttribute('data-thread', { timeout: remaining() }) !== thread ||
            await row.locator(layout.question).textContent({ timeout: remaining() }) !== question)
          return failed('identity')
        received = true
        const state = await row.getAttribute('data-state', { timeout: remaining() })
        if (state === 'input') {
          const button = row.locator('button[data-action="continue"]')
          if (continued || await row.locator('button').count() !== 1 ||
              await button.count() !== 1 || await button.innerText({ timeout: remaining() }) !== 'Continue generating')
            return failed('needs-user', true)
          continued = true
          await button.click({ timeout: remaining() })
          await button.waitFor({ state: 'detached', timeout: remaining() })
        } else if (state === 'done') {
          const target = row.locator(layout.reply)
          const message = await row.getAttribute('data-message', { timeout: remaining() })
          const first = await target.evaluate(extract, undefined, { timeout: remaining() })
          await delay(Math.min(160, remaining()))
          const final = await target.evaluate(extract, undefined, { timeout: remaining() })
          // Require the terminal marker, declared block count, verified
          // identity and stable output together. Length alone is insufficient.
          const proof = await row.evaluate((node, selector) => ({
            thread: node.getAttribute('data-thread'), message: node.getAttribute('data-message'),
            question: node.querySelector(selector)?.textContent,
            count: Number(node.getAttribute('data-blocks')), chars: Number(node.getAttribute('data-chars')),
            state: node.getAttribute('data-state'),
            owner: node.closest('main')?.getAttribute('data-thread'),
            service: node.closest('main')?.getAttribute('data-service')
          }), layout.question, { timeout: remaining() })
          if (!message || message !== proof.message || proof.thread !== thread ||
              proof.owner !== thread || proof.service !== service || proof.question !== question || page.url() !== url)
            return failed('identity')
          const complete = proof.state === 'done' && first.body === final.body &&
            proof.count > 0 && proof.chars > 0 &&
            final.blocks === proof.count && final.chars === proof.chars && !!final.body.trim()
          return { received: 'yes', generated: 'yes', collected: complete ? 'yes' : 'no',
            reason: complete ? undefined : 'incomplete', recoverable: !complete,
            answer: { service, thread, request: request.request, message, url, body: final.body,
              quality: complete ? 'complete' : 'incomplete' } }
        }
        await delay(Math.min(45, remaining()))
      }
    } catch (error) {
      const timedOut = Date.now() >= deadline || (error instanceof Error && error.name === 'TimeoutError')
      return failed(page?.isClosed() ? 'closed' : timedOut ? 'deadline' : 'extraction', received)
    }
  }
}
