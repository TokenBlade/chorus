import path from 'path'
import { app, clipboard, Notification } from 'electron'
import { getDb } from '../db/db'
import {
  deleteProviderMessage,
  getCapture,
  getTurnCaptureView,
} from '../db/captureRepo'
import type { DbLike } from '../db/sql'
import { CaptureNormalizer } from '../capture/normalizer'
import { CaptureStore } from '../capture/store'
import { CaptureRecorder } from '../capture/recorder'
import { createDefaultWireRegistry } from '../capture/adapters'
import { replayCaptures } from '../capture/replay'
import type { ProviderWireRegistry } from '../capture/registry'
import type { CaptureEvent, CaptureTurnView, RawCapture } from '../types/capture'
import type { AppSettings } from '../types/settings'
import { loadSettings, saveSettings, type SettingsPatch } from '../settings/store'
import type { ProviderName } from '../types/provider'
import { ALL_PROVIDERS } from '../types/provider'
import { acquireProviderLock, ensurePage, getOpenPages, onContextCreated } from './browserSessionManager'
import {
  captureTextFromVisiblePage,
  captureTextToTurn,
  findVisiblePage,
  isKnownProvider,
  type ManualCaptureResult,
} from './manualCapture'
import { providerForUrl } from '../capture/registry'
import { registerCaptureHotkey, unregisterCaptureHotkey } from './hotkeys'
import { isPageExcludedFromCapture } from '../capture/recorder'

export type CaptureServiceDeps = {
  emit: (event: CaptureEvent) => void
  db?: DbLike
  settingsPath?: string
  capturesDir?: string
}

export type ManualCaptureInput = {
  turnId?: string
  provider?: string
  text?: string
}

export type ReparseResult = {
  status: string
  inserted: number
  messageIds: string[]
}

export type CaptureService = {
  settings: AppSettings
  store: CaptureStore
  normalizer: CaptureNormalizer
  db: DbLike
  setActiveConversation(conversationId: string | null): void
  getActiveConversation(): string | null
  getSettings(): AppSettings
  updateSettings(patch: SettingsPatch): AppSettings
  captureManual(input: ManualCaptureInput): Promise<ManualCaptureResult>
  listTurn(turnId: string): CaptureTurnView
  deleteMessage(messageId: string): boolean
  openThread(provider: string, url?: string): Promise<void>
  getCaptureById(captureId: string): RawCapture | undefined
  reparseCapture(captureId: string): ReparseResult
  getRegistry(): ProviderWireRegistry
  setActiveProviders(providers: ProviderName[]): void
  markProviderActive(provider: ProviderName, source?: 'dom' | 'wire'): void
  markProviderInactive(provider: ProviderName, source?: 'dom' | 'wire'): void
  dispose(): Promise<void>
}

let service: CaptureService | null = null
let hotkeyBusy = false

function notify(title: string, body: string): void {
  try {
    if (!Notification.isSupported()) return
    new Notification({ title, body, silent: false }).show()
  } catch (err) {
    console.warn('[CaptureService] Notification failed:', err)
  }
}

function providerLabel(provider: ProviderName): string {
  return ALL_PROVIDERS.find((entry) => entry.id === provider)?.label ?? provider
}

export function initCaptureService(deps: CaptureServiceDeps): CaptureService {
  if (service) return service

  const db = deps.db ?? getDb()
  const settingsPath = deps.settingsPath ?? path.join(app.getPath('userData'), 'settings.json')
  const capturesDir = deps.capturesDir ?? path.join(app.getPath('userData'), 'captures')
  const settings = loadSettings(settingsPath).settings

  let activeConversationId: string | null = null
  const activeSince = new Map<ProviderName, { startedAt: number; sources: Set<string> }>()
  const registry = createDefaultWireRegistry()
  let recorder: CaptureRecorder | null = null
  let detachContextListener: (() => void) | null = null

  const store = new CaptureStore({
    baseDir: capturesDir,
    db,
    maxBodyBytes: settings.maxBodyBytes,
    bodyReadTimeoutMs: settings.bodyReadTimeoutMs,
    onOverflow: (dropped) => {
      deps.emit({ type: 'error', provider: dropped.provider, error: 'QUEUE_OVERFLOW' })
    },
  })

  const normalizer = new CaptureNormalizer({
    db,
    emit: deps.emit,
    activeConversationId: () => activeConversationId,
    syncProviderResults: settings.syncProviderResults,
  })

  function captureVisiblePages() {
    // Never let a kept web-synthesis tab become the hotkey/manual capture target.
    return getOpenPages().filter((page) => !isPageExcludedFromCapture(page))
  }

  async function runHotkeyCapture(): Promise<void> {
    if (hotkeyBusy) return
    hotkeyBusy = true
    let provider: ProviderName | null = null
    try {
      const text = clipboard.readText()
      if (!text.trim()) {
        notify('Chorus capture', 'Clipboard is empty — copy the answer first.')
        return
      }
      const page = await findVisiblePage(captureVisiblePages())
      if (!page) throw new Error('NO_PROVIDER')
      provider = providerForUrl(page.url())
      if (!provider) throw new Error('NO_PROVIDER')
      const result = captureTextFromVisiblePage({
        normalizer,
        provider,
        threadUrl: page.url(),
        text,
      })
      notify(
        'Chorus capture',
        `Captured ${result.charCount.toLocaleString()} chars from ${providerLabel(result.provider)}`
      )
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.warn('[CaptureService] Hotkey capture failed:', message)
      if (provider) deps.emit({ type: 'error', provider, error: message })
      notify('Chorus capture', message === 'NO_PROVIDER' ? 'No active provider tab found.' : message)
    } finally {
      hotkeyBusy = false
    }
  }

  const captureService: CaptureService = {
    settings,
    store,
    normalizer,
    db,

    setActiveConversation(conversationId: string | null): void {
      activeConversationId = conversationId
    },

    getActiveConversation(): string | null {
      return activeConversationId
    },

    getSettings(): AppSettings {
      return captureService.settings
    },

    updateSettings(patch: SettingsPatch): AppSettings {
      const previousHotkey = captureService.settings.hotkey
      const next = saveSettings(settingsPath, patch)
      captureService.settings = next

      store.updateLimits({
        maxBodyBytes: next.maxBodyBytes,
        bodyReadTimeoutMs: next.bodyReadTimeoutMs,
      })
      normalizer.setSyncProviderResults(next.syncProviderResults)

      if (next.hotkey !== previousHotkey) {
        registerCaptureHotkey(next.hotkey, runHotkeyCapture)
      }
      return next
    },

    async captureManual(input: ManualCaptureInput): Promise<ManualCaptureResult> {
      let provider = input.provider
      let pageUrl: string | undefined

      if (!provider) {
        const page = await findVisiblePage(captureVisiblePages())
        if (page) {
          provider = providerForUrl(page.url()) ?? undefined
          pageUrl = page.url()
        }
      }
      if (!provider || !isKnownProvider(provider)) throw new Error('UNKNOWN_PROVIDER')

      const text = input.text && input.text.trim() ? input.text : clipboard.readText()
      if (!text.trim()) throw new Error('CLIPBOARD_EMPTY')

      if (input.turnId) {
        const result = captureTextToTurn({
          normalizer,
          turnId: input.turnId,
          provider,
          text,
          db,
        })
        notify('Chorus capture', `Captured ${result.charCount.toLocaleString()} chars from ${providerLabel(provider)}`)
        return result
      }

      if (!pageUrl) {
        const page = await findVisiblePage(captureVisiblePages())
        pageUrl = page?.url()
      }
      if (!pageUrl) throw new Error('NO_PROVIDER')

      const result = captureTextFromVisiblePage({
        normalizer,
        provider,
        threadUrl: pageUrl,
        text,
      })
      notify('Chorus capture', `Captured ${result.charCount.toLocaleString()} chars from ${providerLabel(provider)}`)
      return result
    },

    listTurn(turnId: string): CaptureTurnView {
      // Only consider captures that started at/after this turn, so an active
      // stream for a different turn does not make this one look "capturing".
      const query = db.prepare('SELECT created_at FROM queries WHERE id = ?').get(turnId) as
        | { created_at: string }
        | undefined
      const turnStartedAt = query ? new Date(query.created_at).getTime() : 0
      const active = new Set<ProviderName>()
      for (const [provider, state] of activeSince) {
        if (state.sources.size > 0 && state.startedAt >= turnStartedAt - 1000) active.add(provider)
      }
      return getTurnCaptureView(turnId, active, db)
    },

    deleteMessage(messageId: string): boolean {
      return deleteProviderMessage(messageId, db)
    },

    async openThread(provider: string, url?: string): Promise<void> {
      if (!isKnownProvider(provider)) throw new Error('UNKNOWN_PROVIDER')
      const page = await ensurePage(provider)
      if (url && page.url() !== url) {
        const release = await acquireProviderLock(provider)
        try {
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
        } finally {
          release()
        }
      }
      await page.bringToFront()
    },

    getCaptureById(captureId: string): RawCapture | undefined {
      return getCapture(captureId, db)
    },

    reparseCapture(captureId: string): ReparseResult {
      // Reparse is intentionally unaware of user deletions: once a message row
      // is deleted, the capture looks fresh and can be reinserted. Raw-first
      // replay must not be used as an undo/restore mechanism.
      const capture = getCapture(captureId, db)
      if (!capture) throw new Error('CAPTURE_NOT_FOUND')
      const adapter = registry.findByProvider(capture.provider)
      if (!adapter) throw new Error('NO_PARSER')
      const body = store.readBody(capture)
      if (body === undefined) throw new Error('NO_BODY')
      const parsed = adapter.parse({ ...capture, responseBody: body })
      const result = normalizer.reparse(capture, parsed)
      const status =
        capture.httpStatus !== undefined && capture.httpStatus >= 400
          ? 'ignored'
          : parsed.status ?? 'parsed'
      return {
        status,
        inserted: result.inserted,
        messageIds: result.messageIds,
      }
    },

    getRegistry(): ProviderWireRegistry {
      return registry
    },

    setActiveProviders(providers: ProviderName[]): void {
      activeSince.clear()
      const now = Date.now()
      for (const provider of providers) {
        activeSince.set(provider, { startedAt: now, sources: new Set(['dom']) })
      }
    },

    markProviderActive(provider: ProviderName, source: 'dom' | 'wire' = 'dom'): void {
      const existing = activeSince.get(provider)
      if (existing) {
        existing.sources.add(source)
        existing.startedAt = Math.min(existing.startedAt, Date.now())
      } else {
        activeSince.set(provider, { startedAt: Date.now(), sources: new Set([source]) })
      }
    },

    markProviderInactive(provider: ProviderName, source: 'dom' | 'wire' = 'dom'): void {
      const existing = activeSince.get(provider)
      if (!existing) return
      existing.sources.delete(source)
      if (existing.sources.size === 0) activeSince.delete(provider)
    },

    async dispose(): Promise<void> {
      detachContextListener?.()
      detachContextListener = null
      recorder?.detach()
      recorder = null
      unregisterCaptureHotkey()
      await Promise.race([
        store.flush(),
        new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
      ])
      store.close()
      service = null
    },
  }

  // Best-effort cleanup of expired raw bodies; messages/conversation rows stay.
  try {
    const removed = store.cleanupExpiredRaw(settings.rawRetentionDays)
    if (removed > 0) console.log(`[CaptureService] Purged raw bodies for ${removed} captures`)
  } catch (err) {
    console.warn('[CaptureService] Raw retention cleanup failed:', err)
  }

  recorder = new CaptureRecorder({
    registry,
    store,
    normalizer,
    db,
    emit: deps.emit,
    captureMode: () => captureService.settings.captureMode,
    onCaptureStart: (provider) => captureService.markProviderActive(provider, 'wire'),
    onCaptureEnd: (provider) => captureService.markProviderInactive(provider, 'wire'),
  })
  // Compose store overflow observability with recorder active-state cleanup.
  store.onOverflow = (dropped) => {
    deps.emit({ type: 'error', provider: dropped.provider, error: 'QUEUE_OVERFLOW' })
    recorder?.handleDropped(dropped.provider)
  }
  detachContextListener = onContextCreated((context) => recorder?.attach(context))

  // Crash recovery: raw captures written before a quit/crash are reparsed with
  // the current adapters (design §14). Deferred so window first-paint is not
  // blocked by up to 200 body reads/parses; idempotent via message anchoring.
  setImmediate(() => {
    if (!service) return
    try {
      const recovered = replayCaptures({
        db,
        store,
        normalizer,
        registry,
        status: 'raw',
        limit: 200,
      })
      const parsed = recovered.filter((result) => !result.error).length
      if (recovered.length > 0) {
        console.log(`[CaptureService] Recovered ${parsed}/${recovered.length} unparsed raw captures`)
      }
    } catch (err) {
      console.warn('[CaptureService] Raw capture recovery failed:', err)
    }
  })

  registerCaptureHotkey(settings.hotkey, runHotkeyCapture)
  // The capture hotkey path needs the visible page even before a BrowserWindow
  // exposes one, so capture-service exposes no extra window coupling.

  service = captureService
  return service
}

export function getCaptureService(): CaptureService {
  if (!service) throw new Error('Capture service not initialized')
  return service
}

export async function disposeCaptureService(): Promise<void> {
  if (!service) return
  await service.dispose()
}
