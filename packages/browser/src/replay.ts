import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser } from '../../core/src/contracts.ts'
import { sites, type Site } from './acceptance.ts'
import { siteAdapter } from './adapter.ts'
import { Journal } from './journal.ts'
import { layouts } from './layouts.ts'
import { isolate } from './profile.ts'

// Test transport only. Never attach to an existing profile or expose an
// external-origin override. One process, separate storage for each site.
export async function openReplay(origins: Record<Site, string>, directory: string) {
  const selected = sites.map(site => {
    const origin = origins[site]
    if (typeof origin !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) ||
        new URL(origin).origin !== origin) throw Error('Expected loopback origin')
    return { site, origin }
  })
  if (new Set(selected.map(s => s.origin)).size !== selected.length) throw Error('Overlapping origins')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const chrome = await chromium.launch({
    channel: 'chrome', headless: true, env: { HOME: directory, TMPDIR: directory, PATH: process.env.PATH ?? '' }
  })
  let journal: Journal | undefined
  try {
    journal = new Journal(join(directory, 'receipts.sqlite'))
    const adapters = new Map<string, Browser>()
    for (const { site, origin } of selected) {
      const context = await chrome.newContext({ serviceWorkers: 'block', acceptDownloads: false })
      await isolate(context, origin)
      adapters.set(site, siteAdapter({
        origin, service: site, layout: layouts[site], open: () => context.newPage()
      }, journal))
    }
    const browser: Browser & { close(): Promise<void> } = {
      async execute(r, canSend) {
        const adapter = adapters.get(r.service)
        if (!adapter) return { received: 'no', generated: 'no', collected: 'no', reason: 'unavailable' }
        return adapter.execute(r, canSend)
      },
      async close() {
        try { await chrome.close() } finally { journal?.close() }
      }
    }
    return browser
  } catch (error) {
    journal?.close()
    await chrome.close()
    throw error
  }
}
