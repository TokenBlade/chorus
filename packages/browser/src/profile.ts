import { lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type BrowserContext, type Page } from 'playwright'
import { sites, type ApprovedSite, type Site } from './acceptance.ts'
import { siteAdapter } from './adapter.ts'
import { layouts } from './layouts.ts'
import { Journal } from './journal.ts'

interface Registration {
  origin: string
  permissionReference: string
  scope: ApprovedSite['scope']
  checkAccount(page: Page): Promise<boolean>
}

// A registration requires reviewed evidence and a site-specific account
// check. A URL, a login, or a process environment flag alone is insufficient.
const registrations = new Map<Site, Registration>()

export function registered(site: Site) { return registrations.has(site) }

export async function openRegistered(site: Site, root: string) {
  const registration = registrations.get(site)
  if (!registration || new URL(registration.origin).protocol !== 'https:') throw Error('Unavailable provider')
  return openProfile(site, root, registration, false)
}

export async function openTestProfile(site: Site, root: string, origin: string, checkAccount: Registration['checkAccount']) {
  if (typeof origin !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin))
    throw Error('Expected loopback origin')
  return openProfile(site, root, {
    origin, checkAccount, permissionReference: 'loopback-only', scope: 'submit-followup-extract'
  }, true)
}

async function openProfile(site: Site, root: string, reg: Registration, local: boolean) {
  const { origin, scope, checkAccount, permissionReference } = reg
  if (!sites.includes(site) || new URL(origin).origin !== origin || scope !== 'submit-followup-extract' ||
      !permissionReference.trim() || typeof checkAccount !== 'function') throw Error('Invalid registration')
  const dir = join(root, local ? 'fixture-' + site : site)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077) throw Error('Unsafe profile')
  const profile = join(dir, 'chrome')
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  if (!lstatSync(profile).isDirectory()) throw Error('Unsafe Chrome directory')
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chrome', headless: local, serviceWorkers: 'block', acceptDownloads: false,
    env: { HOME: dir, TMPDIR: dir, PATH: process.env.PATH ?? '' }
  })
  let journal: Journal | undefined
  try {
    await isolate(context, origin)
    const page = await context.newPage()
    const layout = layouts[site]
    const home = origin + layout.home
    const response = await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 15000 })
    if (!response?.ok() || page.url() !== home || !await checkAccount(page))
      throw Error('Account verification required')
    await page.close()
    journal = new Journal(join(dir, 'receipts.sqlite'))
    const browser = siteAdapter({ origin, service: site, layout, open: () => context.newPage(), checkAccount }, journal)
    return {
      site, browser, loggedIn: true, scope, permissionReference,
      async close() {
        try { await context.close() } finally { journal?.close() }
      }
    }
  } catch (error) {
    journal?.close()
    await context.close()
    throw error
  }
}

export async function isolate(context: BrowserContext, origin: string) {
  await context.routeWebSocket('**/*', socket => socket.close())
  await context.route('**/*', async route => {
    if (new URL(route.request().url()).origin !== origin) return route.abort()
    try {
      const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
      try {
        if (response.status() >= 300 && response.status() < 400) return await route.abort()
        await route.fulfill({ response })
      } finally { await response.dispose() }
    } catch { await route.abort().catch(() => {}) }
  })
}
