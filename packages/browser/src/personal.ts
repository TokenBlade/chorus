import { lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium, type BrowserContext } from 'playwright'
import type { Browser } from '../../core/src/contracts.ts'
import { sites, type Site } from './acceptance.ts'
import { Journal } from './journal.ts'
import { origins, websiteAdapter, websites } from './web.ts'

export function personalProfile(home = homedir()) {
  const dir = join(home, 'Library', 'Application Support', 'ChorusV2-Acceptance', 'chrome')
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (!stat?.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) ||
      realpathSync(dir) !== dir || !lstatSync(join(dir, 'Default'), { throwIfNoEntry: false })?.isDirectory())
    throw Error('missing-dedicated-profile')
  if (lstatSync(join(dir, 'SingletonLock'), { throwIfNoEntry: false })) throw Error('profile-in-use')
  return dir
}

export async function openPersonalChrome() {
  const dir = personalProfile()
  // Keep Chrome's normal macOS credential store. Never export auth state,
  // expose a TCP debugger, remove a lock, or fall back to a blank profile.
  return chromium.launchPersistentContext(dir, {
    channel: 'chrome', headless: false, chromiumSandbox: true, acceptDownloads: false,
    ignoreDefaultArgs: ['--use-mock-keychain', '--password-store=basic', '--unsafely-disable-devtools-self-xss-warnings'],
    env: { HOME: homedir(), PATH: process.env.PATH ?? '', TMPDIR: process.env.TMPDIR ?? '/tmp' }
  })
}

export async function checkHome(context: BrowserContext, site: Site) {
  const page = await context.newPage()
  const l = websites[site]
  const home = origins[site] + l.home
  try {
    const response = await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 25000 })
    if (!response?.ok()) return { site, ready: false, reason: 'http-' + response?.status() }
    await Promise.all([page.locator(l.input).first().waitFor({ timeout: 12000 }),
      page.locator(l.account).first().waitFor({ state: 'attached', timeout: 12000 })]).catch(() => {})
    const expected = page.url() === home
    const editor = expected && await page.locator(l.input).count() === 1
    const account = expected && await page.locator(l.account).count() > 0
    const blocked = !expected || await page.locator(l.blocked).filter({ visible: true }).count() > 0
    return { site, expected, editor, account, blocked, ready: editor && account && !blocked }
  } catch { return { site, ready: false, reason: 'navigation' } }
}

export function personalPlan(targets: string, limit: number) {
  const allowed = targets.split(',') as Site[]
  if (!allowed.every(s => sites.includes(s)) || new Set(allowed).size !== allowed.length ||
      !Number.isSafeInteger(limit) || limit < allowed.length || limit > 30) throw Error('invalid-personal-plan')
  return { allowed, limit }
}

export function connectPersonal(context: BrowserContext, path: string, targets: string, limit: number) {
  const { allowed } = personalPlan(targets, limit)
  const journal = new Journal(path)
  const adapters = new Map<string, Browser>(allowed.map(site => [
    site, websiteAdapter(site, journal, () => context.newPage())
  ]))
  let remaining = limit
  const browser: Browser = {
    async execute(request, canSend) {
      const adapter = adapters.get(request.service)
      if (!adapter || (request.operation === 'send' && remaining === 0))
        return { received: 'no', generated: 'no', collected: 'no', reason: adapter ? 'limit' : 'unavailable' }
      if (request.operation === 'send') remaining--
      return adapter.execute(request, canSend)
    }
  }
  return { browser, allowed, close: () => journal.close() }
}
