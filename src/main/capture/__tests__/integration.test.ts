import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { AddressInfo } from 'node:net'
import type { Browser, BrowserContext } from 'playwright'
import { chromium } from 'playwright'
import { createTestDb, closeTestDb, type TestDb } from '../../db/__tests__/helpers'
import { CaptureStore } from '../store'
import { CaptureNormalizer } from '../normalizer'
import { CaptureRecorder } from '../recorder'
import { createDefaultWireRegistry } from '../adapters'
import { listCaptures } from '../../db/captureRepo'
import { listMessagesForTurn } from '../../db/captureRepo'

const SIMPLE_SSE = fs.readFileSync(
  path.join(process.cwd(), 'src/main/capture/__tests__/fixtures/chatgpt/simple.sse.txt'),
  'utf8'
)

const HTML = '<!doctype html><html><body><h1>Chorus capture integration</h1></body></html>'

let browser: Browser | null = null
let server: http.Server | null = null
let baseUrl = ''

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/sse') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.end(SIMPLE_SSE)
      return
    }
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(HTML)
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`
  browser = await chromium.launch({ headless: true })
}, 60_000)

afterAll(async () => {
  await browser?.close()
  await new Promise<void>((resolve) => {
    if (!server) return resolve()
    server.close(() => resolve())
  })
})

describe('capture integration (Playwright + local SSE)', () => {
  it('records a real browser fetch into raw captures, normalized messages and one turn', async () => {
    if (!browser) throw new Error('Playwright browser unavailable')
    const testDb: TestDb = createTestDb()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorus-integration-'))
    const events: string[] = []

    const store = new CaptureStore({ baseDir: dir, db: testDb.db })
    const normalizer = new CaptureNormalizer({ db: testDb.db, emit: (event) => events.push(event.type) })
    const recorder = new CaptureRecorder({
      registry: createDefaultWireRegistry(),
      store,
      normalizer,
      db: testDb.db,
      emit: (event) => events.push(event.type),
    })

    const context: BrowserContext = await browser.newContext()
    try {
      await context.route('https://chatgpt.com/**', async (route) => {
        const requestUrl = new URL(route.request().url())
        if (requestUrl.pathname === '/backend-api/conversation') {
          const upstream = await fetch(`${baseUrl}/sse`)
          await route.fulfill({
            status: 200,
            headers: {
              'content-type': 'text/event-stream',
              'access-control-allow-origin': '*',
            },
            body: await upstream.text(),
          })
          return
        }
        await route.fulfill({
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: HTML,
        })
      })

      recorder.attach(context)
      const page = await context.newPage()
      await page.goto('https://chatgpt.com/')
      await page.evaluate(async () => {
        const response = await fetch('/backend-api/conversation', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'next' }),
        })
        await response.text()
      })

      await store.idle()
      // The response event is dispatched asynchronously by Playwright.
      for (let i = 0; i < 50 && listCaptures({ provider: 'chatgpt' }, testDb.db).length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        await store.idle()
      }

      const captures = listCaptures({ provider: 'chatgpt' }, testDb.db)
      expect(captures).toHaveLength(1)
      expect(captures[0].status).toBe('parsed')
      expect(captures[0].parserVersion).toBe('chatgpt@1')

      const rows = testDb.db.prepare('SELECT DISTINCT turn_id FROM provider_messages').all() as {
        turn_id: string
      }[]
      expect(rows).toHaveLength(1)
      const messages = listMessagesForTurn(rows[0].turn_id, testDb.db)
      expect(messages.map((message) => message.role).sort()).toEqual(['assistant', 'user'])
      expect(messages.find((message) => message.role === 'user')?.contentMarkdown).toBe('What is 2+2?')
      expect(messages.find((message) => message.role === 'assistant')?.contentMarkdown).toBe(
        '2 + 2 equals 4.'
      )

      const conversation = testDb.db.prepare('SELECT title, origin FROM conversations').get() as {
        title: string
        origin: string
      }
      expect(conversation.origin).toBe('captured')
      expect(conversation.title).toContain('[Captured] ChatGPT')

      // Replaying the same wire payload is idempotent: new raw row, no new
      // turn/messages (provider message ids anchor the turn).
      await page.evaluate(async () => {
        const response = await fetch('/backend-api/conversation', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'next' }),
        })
        await response.text()
      })
      await store.idle()
      for (let i = 0; i < 50 && listCaptures({ provider: 'chatgpt' }, testDb.db).length < 2; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        await store.idle()
      }

      expect(listCaptures({ provider: 'chatgpt' }, testDb.db)).toHaveLength(2)
      const queryCount = testDb.db.prepare('SELECT COUNT(*) AS n FROM queries').get() as { n: number }
      expect(queryCount.n).toBe(1)
      expect(listMessagesForTurn(rows[0].turn_id, testDb.db)).toHaveLength(2)
    } finally {
      recorder.detach()
      await context.close()
      closeTestDb(testDb)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})
