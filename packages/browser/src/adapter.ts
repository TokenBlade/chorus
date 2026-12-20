import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from 'playwright'
import type { Browser, Evidence, Request } from '../../core/src/contracts.ts'
import { binding, type Journal, type Receipt } from './journal.ts'
import type { Layout } from './layouts.ts'
import { extract } from './markdown.ts'

// Read a single DOM revision. There is no Chorus request ID on the page.
function snapshot(layout: Layout) {
  const roots = document.querySelectorAll(layout.root)
  const rows = Array.from(roots[0]?.querySelectorAll(layout.user + ',' + layout.assistant) ?? [])
  const ids = rows.map(row => row.getAttribute(layout.messageAttribute) ?? '')
  const invalid = roots.length !== 1 || new Set(ids).size !== rows.length ||
    rows.some((row, i) => !ids[i]?.trim() || row.matches(layout.user) !== (i % 2 === 0) ||
      row.matches(layout.assistant) !== (i % 2 === 1))
  const last = rows.at(-1)
  const assistant = last?.matches(layout.assistant) ? last : undefined
  const questions = (assistant ? rows.at(-2) : last)?.querySelectorAll(layout.question)
  const bodies = assistant?.querySelectorAll(layout.body)
  return {
    url: location.href, ids, invalid,
    blocked: !!document.querySelector(layout.blocked),
    busy: !!document.querySelector(layout.stop),
    question: questions?.length === 1 ? questions[0]!.textContent : null,
    done: assistant?.querySelectorAll(layout.done).length === 1,
    size: bodies?.length === 1 ? bodies[0]!.textContent.length : 0
  }
}

function failure(reason: string, receipt?: Receipt, recoverable = false, generated = false): Evidence {
  return { reason, recoverable, received: receipt?.user ? 'yes' : receipt ? 'unknown' : 'no',
    generated: generated ? 'yes' : receipt ? 'unknown' : 'no', collected: 'no' }
}

function remaining(r: Request) {
  const ms = r.deadline - Date.now()
  if (ms <= 0) throw Error('Deadline')
  return ms
}

function timedOut(err: unknown, r: Request) {
  return Date.now() >= r.deadline ||
    (err instanceof Error && (err.name === 'TimeoutError' || err.message === 'Deadline'))
}

function hasPrefix(ids: string[], prefix: string[]) {
  return prefix.every((id, i) => id === ids[i])
}

export type View = ReturnType<typeof snapshot>
export type Reader = (page: Page, capture: boolean) => Promise<View & { part?: ReturnType<typeof extract> }>

type Endpoint = {
  service: string
  origin: string
  layout: Layout
  open: () => Promise<Page>
  checkAccount?: (page: Page) => Promise<boolean>
  read?: Reader
}

export function siteAdapter(endpoint: Endpoint, journal: Journal): Browser {
  const { service, origin, layout } = endpoint
  const pages = new Map<string, Page>()
  const active = new Set<string>()
  const home = origin + layout.home
  const prefix = origin + layout.thread
  const read = (page: Page) => endpoint.read ? endpoint.read(page, false) : page.evaluate(snapshot, layout)
  const isThread = (url: string) => url.startsWith(prefix) && /^[a-zA-Z0-9_-]+$/.test(url.slice(prefix.length))

  async function observe(page: Page, r: Request, receipt: Receipt): Promise<Evidence> {
    let candidate: ReturnType<typeof extract> | undefined
    let peak = 0
    for (;;) {
      remaining(r)
      const view = await read(page)
      if (view.blocked) return failure('needs-user', receipt)
      if (receipt.url ? view.url !== receipt.url : view.url !== home && !isThread(view.url))
        return failure('wrong-thread', receipt)
      const n = receipt.baseline.length
      const count = view.ids.length - n
      if (view.invalid || !hasPrefix(view.ids, receipt.baseline) || count > 2 ||
          (count > 0 && view.question !== r.question) ||
          (receipt.user && receipt.user !== view.ids[n]) ||
          (receipt.message && receipt.message !== view.ids[n+1]))
        return failure('identity', receipt)
      if (count && isThread(view.url)) {
        // On a website without stable message IDs the final identity includes
        // the text. Never bind a growing fragment to the permanent receipt.
        const final = !endpoint.read || (view.done && !view.busy)
        if (!receipt.user || (!receipt.message && count === 2 && final)) {
          receipt.user = view.ids[n]
          if (final) receipt.message = view.ids[n+1]
          receipt.url = view.url
          journal.save(receipt)
        }
        peak = Math.max(peak, view.size)
      }
      if (receipt.message && view.done && !view.busy) {
        if (!view.size || view.size < peak) return failure('incomplete', receipt, false, true)
        let part
        try {
          // Pin extraction to the observed message even if the list re-renders.
          if (endpoint.read) {
            const { part: captured, ...revision } = await endpoint.read(page, true)
            if (JSON.stringify(view) !== JSON.stringify(revision)) return failure('redraw', receipt, true, true)
            if (!captured) return failure('format', receipt, true, true)
            part = captured
          } else {
            const row = page.locator(layout.root).locator(layout.assistant).nth(n / 2)
            part = await row.locator(layout.body).evaluate(extract, {
              row: layout.assistant, attribute: layout.messageAttribute, id: receipt.message, url: view.url
            }, { timeout: Math.min(3000, remaining(r)) })
          }
          remaining(r)
        } catch (err) {
          if (timedOut(err, r)) throw err
          return failure('format', receipt, true, true)
        }
        if (!part.body.trim() || part.chars !== view.size || !part.blocks)
          return failure('incomplete', receipt, true, true)
        if (candidate && candidate.body === part.body && candidate.blocks === part.blocks &&
            candidate.chars === part.chars) {
          const check = await read(page)
          remaining(r)
          if (JSON.stringify(check) !== JSON.stringify(view)) return failure('redraw', receipt, true, true)
          receipt.complete = true
          journal.save(receipt)
          return { received: 'yes', generated: 'yes', collected: 'yes',
            answer: { service, thread: r.thread, request: r.request, message: receipt.message,
              url: receipt.url, body: part.body, quality: 'complete' } }
        }
        candidate = part
      } else candidate = undefined
      const wait = endpoint.read ? (candidate ? 900 : 350) : (candidate ? 180 : 60)
      await delay(Math.min(wait, remaining(r)))
    }
  }

  return {
    async execute(r, canSend = () => true) {
      const { thread } = r
      if (service !== r.service || ![thread, r.request, r.turn, r.attempt, r.question].every(s => s.trim()) ||
          !Number.isSafeInteger(r.deadline)) return failure('invalid-target')
      if (active.has(thread)) return failure('busy')
      active.add(thread)
      let receipt: Receipt | undefined
      let draft: { page: Page, url: string } | undefined
      try {
        remaining(r)
        const prior = journal.latest(thread)
        if (r.operation === 'send') {
          if (prior?.request === r.request) return failure('duplicate', prior)
          if (journal.has(r.request)) return failure('duplicate')
          if (r.previousRequest && prior?.request !== r.previousRequest) return failure('missing-history')
          if (prior && !prior.complete) return failure('unresolved-thread')
        } else {
          if (!prior || prior.binding !== binding(origin, r)) return failure('unknown-request')
          receipt = prior
        }
        const url = prior?.url ?? home
        if (prior?.url && !isThread(url)) return failure('wrong-thread', receipt)
        let page = pages.get(thread)
        if (!page || page.isClosed()) {
          if (receipt && !receipt.url) return failure('unresolved-thread', receipt)
          page = await endpoint.open()
          pages.set(thread, page)
          const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: remaining(r) })
          if (response && !response.ok()) {
            pages.delete(thread)
            return failure('http-' + response.status(), receipt)
          }
        }
        if (endpoint.checkAccount && !await endpoint.checkAccount(page)) return failure('needs-user', receipt)
        if (receipt) {
          if (r.operation === 'collect') await delay(Math.min(160, remaining(r)))
          return await observe(page, r, receipt)
        }
        const before = await read(page)
        if (before.blocked) return failure('needs-user')
        if (before.url !== url || before.invalid || before.busy ||
            (prior ? before.ids.length !== prior.baseline.length + 2 ||
              !hasPrefix(before.ids, prior.baseline) || before.ids.at(-2) !== prior.user ||
              before.ids.at(-1) !== prior.message || !before.done : before.ids.length !== 0))
          return failure('wrong-thread')
        const input = page.locator(layout.input)
        const send = page.locator(layout.send)
        if (await input.count() !== 1 || (!endpoint.read && await send.count() !== 1))
          return failure('ambiguous-controls')
        if (await input.evaluate(el => (el instanceof HTMLTextAreaElement ? el.value : el.textContent).trim(),
          undefined, { timeout: remaining(r) }))
          return failure('existing-draft')
        if (!canSend()) return failure('frozen')
        draft = { page, url }
        await input.fill(r.question, { timeout: remaining(r) })
        if (endpoint.read) {
          // Some composers replace the microphone with Send after the first input.
          await send.first().waitFor({ state: 'visible', timeout: Math.min(5000, remaining(r)) })
          if (await send.count() !== 1) return failure('ambiguous-controls')
        }
        await send.click({ trial: true, timeout: remaining(r) })
        if (endpoint.checkAccount && !await endpoint.checkAccount(page)) return failure('needs-user')
        const filled = await input.evaluate(el => el instanceof HTMLTextAreaElement ? el.value : (el as HTMLElement).innerText,
          undefined, { timeout: remaining(r) })
        if (filled !== r.question) return failure('draft-mismatch')
        const ready = await read(page)
        if (JSON.stringify(before) !== JSON.stringify(ready)) return failure('page-changed')
        if (!canSend()) return failure('frozen')
        remaining(r)
        const next = { request: r.request, binding: binding(origin, r), baseline: before.ids, url: prior?.url }
        journal.reserve(thread, prior?.request, next)
        receipt = next
        await send.click({ timeout: remaining(r) })
        return await observe(page, r, receipt)
      } catch (err) {
        const timeout = timedOut(err, r)
        return failure(timeout ? 'deadline' : 'disconnected', receipt, !!receipt && !timeout)
      } finally {
        if (draft && !receipt) {
          // Never reuse an abandoned draft. Preserve edits and navigated tabs.
          pages.delete(thread)
          const { page, url } = draft
          const untouched = await page.locator(layout.input).evaluate((el, question) => {
            const text = el instanceof HTMLTextAreaElement ? el.value : (el as HTMLElement).innerText
            return text === question || text === ''
          }, r.question, { timeout: 250 }).catch(() => false)
          if (untouched && page.url() === url) await page.close().catch(() => {})
        }
        active.delete(thread)
      }
    }
  }
}
