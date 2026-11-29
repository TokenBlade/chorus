import type { BrowserContext, Page, Response, WebSocket } from 'playwright'
import type { CaptureStore } from './store'
import type { CaptureNormalizer } from './normalizer'
import type { ProviderWireRegistry } from './registry'
import type { CaptureEvent, RawCapture } from '../types/capture'
import type { ProviderName } from '../types/provider'
import { updateCaptureStatus } from '../db/captureRepo'
import type { DbLike } from '../db/sql'

const MAX_WS_BUFFER_BYTES = 8 * 1024 * 1024

// Web synthesis opens a dedicated tab whose prompt/response must not be archived
// as a normal provider answer (design §9.4 uses a SynthesisCaptureSession; a page
// exclusion is the MVP equivalent). WeakSet keeps this leak-free on tab close.
const excludedPages = new WeakSet<Page>()

export function excludePageFromCapture(page: Page): void {
  excludedPages.add(page)
}

export function isPageExcludedFromCapture(page: Page): boolean {
  return excludedPages.has(page)
}

type PageHandlers = {
  onResponse: (response: Response) => void
  onWebSocket: (ws: WebSocket) => void
  onNavigated: () => void
  onClose: () => void
  onCrash: () => void
}

export type RecorderOptions = {
  registry: ProviderWireRegistry
  store: CaptureStore
  normalizer: CaptureNormalizer
  db?: DbLike
  emit: (event: CaptureEvent) => void
  captureMode?: () => 'auto+manual' | 'manual'
  onCaptureStart?: (provider: ProviderName, pageUrl: string) => void
  onCaptureEnd?: (provider: ProviderName) => void
}

/**
 * Attaches to the shared BrowserContext and records provider wire responses.
 *
 * Design §6.1/§6.3: callbacks only enqueue; body reads/storage/parsing happen in
 * CaptureStore's serial queue. attach()/attachPage() are idempotent because the
 * context lifecycle hook can fire more than once (crash rebuild, hot reload).
 */
export class CaptureRecorder {
  private readonly registry: ProviderWireRegistry
  private readonly store: CaptureStore
  private readonly normalizer: CaptureNormalizer
  private readonly emit: (event: CaptureEvent) => void
  private readonly captureMode: () => 'auto+manual' | 'manual'
  private readonly onCaptureStart?: (provider: ProviderName, pageUrl: string) => void
  private readonly onCaptureEnd?: (provider: ProviderName) => void
  private readonly db?: DbLike

  private context: BrowserContext | null = null
  private attached = false
  private readonly pageHandlers = new Map<Page, PageHandlers>()
  private readonly activeProviders = new Map<ProviderName, number>()

  private readonly handlePage = (page: Page): void => {
    this.attachPage(page)
  }

  constructor(options: RecorderOptions) {
    this.registry = options.registry
    this.store = options.store
    this.normalizer = options.normalizer
    this.emit = options.emit
    this.captureMode = options.captureMode ?? (() => 'auto+manual')
    this.onCaptureStart = options.onCaptureStart
    this.onCaptureEnd = options.onCaptureEnd
    this.db = options.db

    // The store calls back after the raw row is written and the body is known.
    this.store.onStored = (capture, body) => this.handleStored(capture, body)
  }

  attach(context: BrowserContext): void {
    if (this.attached && this.context === context) return
    if (this.attached) this.detach()

    this.context = context
    this.attached = true
    context.on('page', this.handlePage)
    for (const page of context.pages()) this.attachPage(page)
  }

  detach(): void {
    if (!this.context) return
    this.context.off('page', this.handlePage)
    for (const page of [...this.pageHandlers.keys()]) this.detachPage(page)
    this.context = null
    this.attached = false
    this.activeProviders.clear()
  }

  isAttached(): boolean {
    return this.attached
  }

  /** Called when CaptureStore drops the oldest queued capture (backpressure). */
  handleDropped(provider: ProviderName): void {
    this.endActive(provider)
  }

  attachPage(page: Page): void {
    if (this.pageHandlers.has(page)) return

    const handlers: PageHandlers = {
      onResponse: (response) => {
        void this.handleResponse(page, response).catch((err) => {
          console.warn('[CaptureRecorder] response handler failed:', err)
        })
      },
      onWebSocket: (ws) => {
        void this.attachWebSocket(page, ws)
      },
      onNavigated: () => {
        // page.url() is read on demand; nothing to cache.
      },
      onClose: () => this.detachPage(page),
      onCrash: () => {
        console.warn(`[CaptureRecorder] Page crashed: ${safePageUrl(page)}`)
        this.detachPage(page)
      },
    }

    this.pageHandlers.set(page, handlers)
    page.on('response', handlers.onResponse)
    page.on('websocket', handlers.onWebSocket)
    page.on('framenavigated', handlers.onNavigated)
    page.on('close', handlers.onClose)
    page.on('crash', handlers.onCrash)
  }

  detachPage(page: Page): void {
    const handlers = this.pageHandlers.get(page)
    if (!handlers) return
    try {
      page.off('response', handlers.onResponse)
      page.off('websocket', handlers.onWebSocket)
      page.off('framenavigated', handlers.onNavigated)
      page.off('close', handlers.onClose)
      page.off('crash', handlers.onCrash)
    } catch {
      // Page may already be gone.
    }
    this.pageHandlers.delete(page)
  }

  private async handleResponse(page: Page, response: Response): Promise<void> {
    if (this.captureMode() === 'manual') return
    if (isPageExcludedFromCapture(page)) return

    let resourceType = ''
    try {
      resourceType = response.request().resourceType()
    } catch {
      return
    }
    // Chromium reports EventSource streams as "eventsource"; missing it would
    // silently drop whole provider streams.
    if (resourceType !== 'xhr' && resourceType !== 'fetch' && resourceType !== 'eventsource') {
      return
    }

    try {
      const mainFrame = page.mainFrame()
      if (response.frame() !== mainFrame) return
    } catch {
      // Fakes/tests may not implement frame(); continue rather than drop data.
    }

    let url: URL
    try {
      url = new URL(response.url())
    } catch {
      return
    }

    let contentType: string | undefined
    try {
      const headers = response.headers()
      contentType = headers['content-type'] ?? headers['Content-Type']
    } catch {
      contentType = undefined
    }

    const match = this.registry.matchResponse(url, contentType, safeMethod(response))
    if (!match) return

    const provider = match.adapter.provider
    const pageUrl = safePageUrl(page)
    this.startActive(provider, pageUrl)

    let requestBody: string | undefined
    try {
      requestBody = response.request().postData() ?? undefined
    } catch {
      requestBody = undefined
    }

    this.store.enqueueCapture({
      provider,
      url: response.url(),
      method: safeMethod(response),
      contentType,
      httpStatus: safeStatus(response),
      requestBody,
      readBody: async () => {
        const finished = response.finished()
        if (finished) await finished.catch(() => {})
        return await response.text()
      },
    })
  }

  /** Called by CaptureStore after the raw row exists and the body is available. */
  handleStored(capture: RawCapture, body: string | undefined): void {
    const provider = capture.provider
    try {
      if (body === undefined) {
        this.emit({ type: 'error', provider, error: capture.error ?? 'NO_BODY' })
        return
      }

      const adapter = this.registry.findByProvider(provider)
      if (!adapter) {
        console.warn(`[CaptureRecorder] No wire adapter for ${provider}`)
        return
      }

      let parsed
      try {
        parsed = adapter.parse({ ...capture, responseBody: body })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        updateCaptureStatus(capture.id, { status: 'parse_failed', error: message }, this.db)
        this.emit({ type: 'error', provider, error: message })
        return
      }

      this.normalizer.normalizeParsed(capture, parsed)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[CaptureRecorder] Failed to normalize capture:', message)
      this.emit({ type: 'error', provider, error: message })
    } finally {
      this.endActive(provider)
    }
  }

  private async attachWebSocket(page: Page, ws: WebSocket): Promise<void> {
    if (this.captureMode() === 'manual') return
    if (isPageExcludedFromCapture(page)) return

    let url: URL
    try {
      url = new URL(ws.url())
    } catch {
      return
    }
    const match = this.registry.matchWebSocket(url)
    if (!match) return

    const provider = match.adapter.provider
    const frames: string[] = []
    const sentFrames: string[] = []
    let buffered = 0
    let dropped = false

    const onFrame = (data: { payload: string | Buffer }): void => {
      let text: string
      if (typeof data.payload === 'string') {
        text = data.payload
      } else {
        text = `base64:${data.payload.toString('base64')}`
      }
      buffered += Buffer.byteLength(text, 'utf8')
      if (buffered > MAX_WS_BUFFER_BYTES) {
        if (!dropped) {
          console.warn(`[CaptureRecorder] WebSocket buffer exceeded ${MAX_WS_BUFFER_BYTES} bytes for ${provider}; dropping further frames`)
          dropped = true
        }
        return
      }
      frames.push(text)
    }

    const onSent = (data: { payload: string | Buffer }): void => {
      const text =
        typeof data.payload === 'string' ? data.payload : `base64:${data.payload.toString('base64')}`
      if (sentFrames.join('').length < 256 * 1024) sentFrames.push(text)
    }

    const onClose = (): void => {
      try {
        ws.off('framereceived', onFrame)
        ws.off('framesent', onSent)
        ws.off('close', onClose)
      } catch {
        // Ignore teardown races.
      }
      if (frames.length === 0) return

      this.startActive(provider, safePageUrl(page))
      this.store.enqueueCapture({
        provider,
        url: ws.url(),
        method: 'WS',
        contentType: 'application/websocket',
        requestBody: sentFrames.join('\n').slice(0, 256 * 1024),
        readBody: async () => frames.join('\n'),
      })
    }

    ws.on('framereceived', onFrame)
    ws.on('framesent', onSent)
    ws.on('close', onClose)
  }

  private startActive(provider: ProviderName, pageUrl: string): void {
    const count = (this.activeProviders.get(provider) ?? 0) + 1
    this.activeProviders.set(provider, count)
    if (count > 1) return
    this.onCaptureStart?.(provider, pageUrl)
    this.emit({ type: 'status', provider, status: 'capturing', threadUrl: pageUrl })
  }

  private endActive(provider: ProviderName): void {
    const count = this.activeProviders.get(provider) ?? 0
    if (count <= 0) return
    if (count > 1) {
      this.activeProviders.set(provider, count - 1)
      return
    }
    this.activeProviders.delete(provider)
    this.onCaptureEnd?.(provider)
  }
}

function safePageUrl(page: Page): string {
  try {
    return page.url()
  } catch {
    return ''
  }
}

function safeStatus(response: Response): number | undefined {
  try {
    return response.status()
  } catch {
    return undefined
  }
}

function safeMethod(response: Response): string | undefined {
  try {
    return response.request().method()
  } catch {
    return undefined
  }
}
