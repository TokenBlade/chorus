import crypto from 'crypto'
import { getDb } from './db'
import type { DbLike } from './sql'
import type { ProviderName } from '../types/provider'
import type {
  SynthesisMode,
  SynthesisRunView,
  SynthesisSourceView,
  SynthesisStatus,
  SynthesisStrategy,
} from '../types/synthesis'

export type InsertSynthesisRunInput = {
  id?: string
  conversationId: string
  turnId: string
  synthesizerProvider?: string
  synthesizerModel?: string
  strategy: SynthesisStrategy
  mode?: SynthesisMode
  prompt: string
  sourcesJson?: string
  status?: SynthesisStatus
  createdAt?: string
}

export type UpdateSynthesisRunPatch = {
  status?: SynthesisStatus
  prompt?: string
  output?: string | null
  originalOutput?: string | null
  sourcesJson?: string | null
  strategy?: SynthesisStrategy
  error?: string | null
  completedAt?: string | null
  editedAt?: string | null
  synthesizerProvider?: string | null
  synthesizerModel?: string | null
}

type RunRow = {
  id: string
  conversation_id: string
  turn_id: string
  synthesizer_provider: string | null
  synthesizer_model: string | null
  strategy: string
  prompt: string
  output: string | null
  original_output: string | null
  sources_json: string | null
  status: string
  error: string | null
  created_at: string
  completed_at: string | null
  edited_at: string | null
}

function mapSource(row: {
  citation_label: string
  message_id: string
  provider: string
  thread_url: string | null
  char_count: number | null
}): SynthesisSourceView {
  return {
    label: row.citation_label,
    messageId: row.message_id,
    provider: row.provider as ProviderName,
    threadUrl: row.thread_url ?? undefined,
    charCount: row.char_count ?? 0,
  }
}

export function insertSynthesisRun(
  input: InsertSynthesisRunInput,
  db: DbLike = getDb()
): string {
  const id = input.id ?? crypto.randomUUID()
  db.prepare(
    `INSERT INTO synthesis_runs
       (id, conversation_id, turn_id, synthesizer_provider, synthesizer_model, strategy,
        prompt, sources_json, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id, input.conversationId, input.turnId, input.synthesizerProvider ?? null,
    input.synthesizerModel ?? null, input.strategy, input.prompt,
    input.sourcesJson ?? null, input.status ?? 'pending',
    input.createdAt ?? new Date().toISOString()
  )
  return id
}

export function updateSynthesisRun(
  id: string,
  patch: UpdateSynthesisRunPatch,
  db: DbLike = getDb()
): void {
  const columnMap: Record<string, string> = {
    status: 'status',
    prompt: 'prompt',
    output: 'output',
    originalOutput: 'original_output',
    sourcesJson: 'sources_json',
    strategy: 'strategy',
    error: 'error',
    completedAt: 'completed_at',
    editedAt: 'edited_at',
    synthesizerProvider: 'synthesizer_provider',
    synthesizerModel: 'synthesizer_model',
  }
  const fields: string[] = []
  const values: unknown[] = []
  for (const [key, col] of Object.entries(columnMap)) {
    const value = (patch as Record<string, unknown>)[key]
    if (value !== undefined) {
      fields.push(`${col} = ?`)
      values.push(value)
    }
  }
  if (fields.length === 0) return
  values.push(id)
  db.prepare(`UPDATE synthesis_runs SET ${fields.join(', ')} WHERE id = ?`).run(...values)
}

export function replaceSynthesisSources(
  synthesisId: string,
  sources: SynthesisSourceView[],
  db: DbLike = getDb()
): void {
  db.prepare('DELETE FROM synthesis_sources WHERE synthesis_id = ?').run(synthesisId)
  const insert = db.prepare(
    'INSERT INTO synthesis_sources (synthesis_id, message_id, citation_label) VALUES (?, ?, ?)'
  )
  for (const source of sources) {
    insert.run(synthesisId, source.messageId, source.label)
  }
}

export function listSynthesisSources(
  synthesisId: string,
  db: DbLike = getDb()
): SynthesisSourceView[] {
  const rows = db.prepare(
    `SELECT s.citation_label, s.message_id, m.provider, m.thread_url,
            length(m.content_markdown) AS char_count
       FROM synthesis_sources s
       LEFT JOIN provider_messages m ON m.id = s.message_id
      WHERE s.synthesis_id = ?
      ORDER BY s.citation_label ASC`
  ).all(synthesisId) as {
    citation_label: string
    message_id: string
    provider: string | null
    thread_url: string | null
    char_count: number | null
  }[]
  return rows.map((row) => mapSource({ ...row, provider: row.provider ?? 'unknown' }))
}

function mapRun(row: RunRow, sources: SynthesisSourceView[]): SynthesisRunView {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    turnId: row.turn_id,
    synthesizerProvider: row.synthesizer_provider ?? undefined,
    synthesizerModel: row.synthesizer_model ?? undefined,
    strategy: row.strategy as SynthesisStrategy,
    prompt: row.prompt,
    output: row.output ?? undefined,
    originalOutput: row.original_output ?? undefined,
    sources,
    status: row.status as SynthesisStatus,
    error: row.error ?? undefined,
    createdAt: row.created_at,
    completedAt: row.completed_at ?? undefined,
    editedAt: row.edited_at ?? undefined,
  }
}

export function getSynthesisRun(
  id: string,
  db: DbLike = getDb()
): SynthesisRunView | undefined {
  const row = db.prepare('SELECT * FROM synthesis_runs WHERE id = ?').get(id) as RunRow | undefined
  if (!row) return undefined
  return mapRun(row, listSynthesisSources(id, db))
}

export function listSynthesisRuns(
  conversationId: string,
  db: DbLike = getDb()
): SynthesisRunView[] {
  const rows = db.prepare(
    'SELECT * FROM synthesis_runs WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC'
  ).all(conversationId) as RunRow[]
  return rows.map((row) => mapRun(row, listSynthesisSources(row.id, db)))
}

export type SynthesisSourcesJson = {
  seed: number
  mode?: import('../types/synthesis').SynthesisMode
  anonymize?: boolean
  sources: SynthesisSourceView[]
}

export function getSynthesisSourcesJson(
  id: string,
  db: DbLike = getDb()
): string | undefined {
  const row = db.prepare('SELECT sources_json FROM synthesis_runs WHERE id = ?').get(id) as
    | { sources_json: string | null }
    | undefined
  return row?.sources_json ?? undefined
}

export function parseSourcesJson(raw: string | null | undefined): SynthesisSourcesJson | undefined {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as SynthesisSourcesJson
    if (!parsed || typeof parsed.seed !== 'number' || !Array.isArray(parsed.sources)) return undefined
    return parsed
  } catch {
    return undefined
  }
}
