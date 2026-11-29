import crypto from 'crypto'
import { getDb } from '../db/db'
import type { DbLike } from '../db/sql'
import { getQuery } from '../db/queryRepo'
import { getConversation } from '../db/conversationRepo'
import { listMessagesForTurn } from '../db/captureRepo'
import {
  getSynthesisRun,
  getSynthesisSourcesJson,
  insertSynthesisRun,
  listSynthesisRuns,
  parseSourcesJson,
  replaceSynthesisSources,
  updateSynthesisRun,
} from '../db/synthesisRepo'
import type {
  LabeledSource,
  SynthesisEvent,
  SynthesisExecutor,
  SynthesisMode,
  SynthesisRunView,
  SynthesisSourceView,
  SynthesisStrategy,
} from '../types/synthesis'
import type { AppSettings } from '../types/settings'
import type { ProviderMessageView } from '../types/capture'
import type { ProviderName } from '../types/provider'
import {
  buildMapPrompt,
  buildSynthesisPrompt,
  estimateTokens,
  labelSources,
  parseSynthesisOutput,
  selectStrategy,
} from './prompt'
import { runLocalExecutor } from './executors/local'
import { runWebExecutor, WEB_SYNTHESIZER_PROVIDERS } from './executors/web'

export type SynthesisRunInput = {
  conversationId: string
  turnId: string
  messageIds?: string[]
  executor?: SynthesisExecutor
  synthesizerProvider?: ProviderName
  model?: string
  mode?: SynthesisMode
}

export type SynthesisServiceOptions = {
  db?: DbLike
  settings: () => AppSettings
  emit?: (event: SynthesisEvent) => void
  /**
   * Test seam: replaces the real executor. Receives the prompt and the run id.
   * Production leaves this undefined and uses web/local executors.
   */
  executorOverride?: (prompt: string, runId: string) => Promise<string>
  now?: () => Date
}

export class SynthesisService {
  private readonly db: DbLike
  private readonly settings: () => AppSettings
  private readonly emit: (event: SynthesisEvent) => void
  private readonly executorOverride?: (prompt: string, runId: string) => Promise<string>
  private readonly now: () => Date
  private readonly running = new Map<string, Promise<void>>()
  private disposed = false

  constructor(options: SynthesisServiceOptions) {
    this.db = options.db ?? getDb()
    this.settings = options.settings
    this.emit = options.emit ?? (() => {})
    this.executorOverride = options.executorOverride
    this.now = options.now ?? (() => new Date())
  }

  /** Insert the run synchronously, then execute in the background. */
  start(input: SynthesisRunInput): string {
    const settings = this.settings()
    const conversation = getConversation(input.conversationId, this.db)
    if (!conversation) throw new Error('CONVERSATION_NOT_FOUND')
    const turn = getQuery(input.turnId, this.db)
    if (!turn || turn.conversationId !== input.conversationId) throw new Error('TURN_NOT_FOUND')

    const selected = this.selectSources(input.turnId, input.messageIds)
    if (selected.length === 0) throw new Error('NO_SOURCES')

    const seed = crypto.randomInt(1, 2_147_483_647)
    const anonymize = settings.anonymizeSources
    const labeled = labelSources(selected, seed, anonymize)

    const provider = input.synthesizerProvider ?? settings.synthesis.synthesizerProvider
    const mode: SynthesisMode = input.mode ?? settings.synthesis.mode
    const executor: SynthesisExecutor = input.executor ?? settings.synthesis.executor
    if (executor === 'web' && !WEB_SYNTHESIZER_PROVIDERS.includes(provider)) {
      throw new Error('UNSUPPORTED_SYNTHESIZER')
    }

    const totalTokens =
      estimateTokens(turn.prompt) +
      labeled.reduce((sum, source) => sum + estimateTokens(source.text), 0)
    const strategy = selectStrategy(totalTokens, settings.synthesis.maxInputTokens)

    const sourceViews: SynthesisSourceView[] = labeled.map((source) => ({
      label: source.label,
      messageId: source.messageId,
      provider: source.provider,
      threadUrl: source.threadUrl,
      charCount: source.text.length,
    }))

    const prompt =
      strategy === 'single_pass'
        ? buildSynthesisPrompt({ question: turn.prompt, sources: labeled, mode })
        : ''

    const runId = insertSynthesisRun(
      {
        conversationId: input.conversationId,
        turnId: input.turnId,
        synthesizerProvider: executor === 'web' ? provider : undefined,
        synthesizerModel: input.model ?? (executor === 'local' ? settings.synthesis.localModel : undefined),
        strategy,
        prompt,
        sourcesJson: JSON.stringify({ seed, mode, anonymize, sources: sourceViews }),
        status: 'pending',
        createdAt: this.now().toISOString(),
      },
      this.db
    )

    const task = this.execute(runId, {
      conversationId: input.conversationId,
      turnId: input.turnId,
      question: turn.prompt,
      labeled,
      provider,
      model: input.model,
      mode,
      executor,
      strategy,
      sourceViews,
    }).finally(() => {
      this.running.delete(runId)
    })
    this.running.set(runId, task)
    return runId
  }

  /**
   * Stop writing results during shutdown. In-flight executors cannot be
   * cancelled safely (web tab / local HTTP), so they are allowed to finish but
   * must not touch the DB after closeDb().
   */
  dispose(): void {
    this.disposed = true
  }

  /** Wait for all background runs (tests and graceful shutdown). */
  async whenIdle(): Promise<void> {
    while (this.running.size > 0) {
      await Promise.allSettled([...this.running.values()])
    }
  }

  getRun(id: string): SynthesisRunView | undefined {
    const run = getSynthesisRun(id, this.db)
    if (!run) return undefined
    return this.decorate(run)
  }

  listRuns(conversationId: string): SynthesisRunView[] {
    return listSynthesisRuns(conversationId, this.db).map((run) => this.decorate(run))
  }

  updateOutput(id: string, output: string): SynthesisRunView {
    const run = getSynthesisRun(id, this.db)
    if (!run) throw new Error('SYNTHESIS_NOT_FOUND')
    updateSynthesisRun(
      id,
      {
        output,
        editedAt: this.now().toISOString(),
      },
      this.db
    )
    return this.decorate(getSynthesisRun(id, this.db)!)
  }

  private selectSources(turnId: string, messageIds?: string[]): ProviderMessageView[] {
    const wanted = messageIds && messageIds.length > 0 ? new Set(messageIds) : null
    const messages = listMessagesForTurn(turnId, this.db).filter(
      (message) =>
        message.role === 'assistant' &&
        message.contentMarkdown.trim().length > 0 &&
        (!wanted || wanted.has(message.id))
    )

    // Deduplicate identical answers, keeping the longer copy.
    const byHash = new Map<string, ProviderMessageView>()
    for (const message of messages) {
      const existing = byHash.get(message.contentHash)
      if (!existing || message.contentMarkdown.length > existing.contentMarkdown.length) {
        byHash.set(message.contentHash, message)
      }
    }

    // At most one source per provider: the most recently captured one.
    const byProvider = new Map<ProviderName, ProviderMessageView>()
    for (const message of byHash.values()) {
      const existing = byProvider.get(message.provider)
      if (!existing || message.capturedAt > existing.capturedAt) {
        byProvider.set(message.provider, message)
      }
    }

    return [...byProvider.values()].sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))
  }

  private async execute(
    runId: string,
    input: {
      conversationId: string
      turnId: string
      question: string
      labeled: LabeledSource[]
      provider: ProviderName
      model?: string
      mode: SynthesisMode
      executor: SynthesisExecutor
      strategy: SynthesisStrategy
      sourceViews: SynthesisSourceView[]
    }
  ): Promise<void> {
    try {
      updateSynthesisRun(runId, { status: 'running' }, this.db)
      this.emit({ type: 'status', synthesisId: runId, status: 'running' })

      let prompt: string
      let raw: string
      if (input.strategy === 'single_pass') {
        const executePrompt = this.executorFor(runId, input, true)
        prompt = buildSynthesisPrompt({
          question: input.question,
          sources: input.labeled,
          mode: input.mode,
        })
        updateSynthesisRun(runId, { prompt }, this.db)
        raw = await executePrompt(prompt)
      } else {
        // Intermediate map summaries must not leave N extra tabs behind; only
        // the final synthesis tab is eligible to be kept.
        const mapExecutor = this.executorFor(runId, input, false)
        const summaries: LabeledSource[] = []
        for (const source of input.labeled) {
          const summary = await mapExecutor(buildMapPrompt(source))
          if (!summary.trim()) throw new Error('EMPTY_SUMMARY')
          summaries.push({ ...source, text: summary })
        }
        prompt = buildSynthesisPrompt({
          question: input.question,
          sources: summaries,
          mode: input.mode,
        })
        updateSynthesisRun(runId, { prompt }, this.db)
        raw = await this.executorFor(runId, input, true)(prompt)
      }
      if (!raw.trim()) throw new Error('EMPTY_RESPONSE')
      if (this.disposed) return

      const labels = input.labeled.map((source) => source.label)
      const parsed = parseSynthesisOutput(raw, labels)
      const now = this.now().toISOString()

      // Persist citation rows first; a message deleted mid-run must not flip a
      // successful synthesis to failed. The run still completes with citations
      // that survive (the source table drops rows for deleted messages).
      try {
        replaceSynthesisSources(runId, input.sourceViews, this.db)
      } catch (err) {
        console.warn('[Synthesis] Could not persist all citation sources:', err)
      }

      updateSynthesisRun(
        runId,
        {
          status: 'completed',
          output: raw,
          originalOutput: raw,
          completedAt: now,
        },
        this.db
      )
      this.emit({ type: 'completed', synthesisId: runId, output: parsed })
    } catch (err) {
      if (this.disposed) return
      const message = err instanceof Error ? err.message : String(err)
      updateSynthesisRun(
        runId,
        { status: 'failed', error: message, completedAt: this.now().toISOString() },
        this.db
      )
      this.emit({ type: 'error', synthesisId: runId, error: message })
    }
  }

  /** Mark runs interrupted by an app crash as failed on startup. */
  recoverInterruptedRuns(): number {
    const result = this.db.prepare(
      `UPDATE synthesis_runs
          SET status = 'failed', error = 'INTERRUPTED', completed_at = ?
        WHERE status IN ('pending', 'running')`
    ).run(this.now().toISOString())
    return Number(result.changes)
  }

  private executorFor(
    runId: string,
    input: { executor: SynthesisExecutor; provider: ProviderName; model?: string },
    keepFinalTab = true
  ): (prompt: string) => Promise<string> {
    if (this.disposed) throw new Error('SYNTHESIS_DISPOSED')

    const guard =
      (run: (prompt: string) => Promise<string>) =>
      async (prompt: string): Promise<string> => {
        if (this.disposed) throw new Error('SYNTHESIS_DISPOSED')
        return run(prompt)
      }

    if (this.executorOverride) {
      return guard((prompt) => this.executorOverride!(prompt, runId))
    }

    const settings = this.settings()
    if (input.executor === 'local') {
      return guard((prompt) =>
        runLocalExecutor({
          endpoint: settings.synthesis.localEndpoint,
          model: input.model ?? settings.synthesis.localModel,
          prompt,
        })
      )
    }
    if (input.executor === 'web') {
      return guard((prompt) =>
        runWebExecutor({
          provider: input.provider,
          prompt,
          keepTab: keepFinalTab && settings.synthesis.keepSynthesisTab,
        })
      )
    }
    throw new Error('NOT_IMPLEMENTED')
  }

  private decorate(run: SynthesisRunView): SynthesisRunView {
    const sourcesJson = parseSourcesJson(getSynthesisSourcesJson(run.id, this.db))
    const output =
      run.output !== undefined ? parseSynthesisOutput(run.output, run.sources.map((s) => s.label)) : undefined
    return {
      ...run,
      mode: sourcesJson?.mode,
      parsed: output,
    }
  }
}
