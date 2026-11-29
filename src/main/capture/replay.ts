import type { DbLike } from '../db/sql'
import type { CaptureStore } from './store'
import type { CaptureNormalizer } from './normalizer'
import type { ProviderWireRegistry } from './registry'
import { listCaptures } from '../db/captureRepo'
import { updateCaptureStatus } from '../db/captureRepo'
import type { ProviderName } from '../types/provider'
import type { RawCapture } from '../types/capture'

export type ReplayOptions = {
  db: DbLike
  store: CaptureStore
  normalizer: CaptureNormalizer
  registry: ProviderWireRegistry
  provider?: ProviderName
  since?: string
  status?: RawCapture['status']
  limit?: number
  offset?: number
  dryRun?: boolean
}

export type ReplayResult = {
  captureId: string
  provider: ProviderName
  status: string
  parsedMessages?: number
  inserted?: number
  skipped?: number
  error?: string
}

/**
 * Re-runs the current parser over stored raw captures (design §7.5).
 *
 * Shared by the CLI and startup crash recovery; parsing is idempotent because
 * the normalizer anchors provider message ids / content to existing turns.
 */
export function replayCaptures(options: ReplayOptions): ReplayResult[] {
  const captures = listCaptures(
    {
      provider: options.provider,
      status: options.status,
      since: options.since,
      limit: options.limit ?? 500,
      offset: options.offset ?? 0,
    },
    options.db
  )

  const results: ReplayResult[] = []

  for (const capture of captures) {
    if (capture.status === 'ignored') continue
    const adapter = options.registry.findByProvider(capture.provider)
    if (!adapter) {
      results.push({ captureId: capture.id, provider: capture.provider, status: 'skipped', error: 'NO_PARSER' })
      continue
    }

    const body = options.store.readBody(capture)
    if (body === undefined) {
      // Expired/purged body: stop retrying this raw row forever on every start.
      if (!options.dryRun && capture.status === 'raw') {
        updateCaptureStatus(capture.id, { status: 'parse_failed', error: 'NO_BODY' }, options.db)
      }
      results.push({ captureId: capture.id, provider: capture.provider, status: 'skipped', error: 'NO_BODY' })
      continue
    }

    try {
      const parsed = adapter.parse({ ...capture, responseBody: body })
      if (options.dryRun) {
        results.push({
          captureId: capture.id,
          provider: capture.provider,
          status: parsed.status ?? 'parsed',
          parsedMessages: parsed.messages.length,
        })
        continue
      }

      const normalized = options.normalizer.reparse(capture, parsed)
      results.push({
        captureId: capture.id,
        provider: capture.provider,
        status: parsed.status ?? 'parsed',
        parsedMessages: parsed.messages.length,
        inserted: normalized.inserted,
        skipped: normalized.skipped,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (!options.dryRun) {
        updateCaptureStatus(capture.id, { status: 'parse_failed', error: message }, options.db)
      }
      results.push({
        captureId: capture.id,
        provider: capture.provider,
        status: 'parse_failed',
        error: message,
      })
    }
  }

  return results
}
