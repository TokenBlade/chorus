import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createTestDb, closeTestDb, type TestDb } from '../../db/__tests__/helpers'
import { createConversation } from '../../db/conversationRepo'
import { createQuery } from '../../db/queryRepo'
import { insertProviderMessage } from '../../db/captureRepo'
import { hashContent } from '../../types/capture'
import { DEFAULT_SETTINGS } from '../../types/settings'
import type { AppSettings } from '../../types/settings'
import type { SynthesisEvent } from '../../types/synthesis'
import { SynthesisService } from '../service'

const OUTPUT = `## 1. 共识
共识内容 [A][B]

## 2. 分歧
无明显分歧。

## 3. 各模型独有洞见
洞见 [A]

## 4. 综合回答
综合结论一 [A]

综合结论二 [B]

## 5. 不确定与待验证
不确定点。
`

describe('SynthesisService', () => {
  let testDb: TestDb
  let conversationId: string
  let turnId: string
  let settings: AppSettings
  let events: SynthesisEvent[]

  beforeEach(() => {
    testDb = createTestDb()
    conversationId = createConversation('Synthesis', 'chorus', testDb.db).id
    turnId = createQuery('What is the best answer?', conversationId, testDb.db).id
    settings = {
      ...DEFAULT_SETTINGS,
      synthesis: { ...DEFAULT_SETTINGS.synthesis, maxInputTokens: 120_000 },
    }
    events = []
  })

  afterEach(() => closeTestDb(testDb))

  function addMessage(
    provider: 'chatgpt' | 'claude' | 'gemini',
    text: string,
    capturedAt?: string
  ): string {
    return insertProviderMessage(
      {
        conversationId,
        turnId,
        provider,
        messageKey: `${provider}:${text}`,
        role: 'assistant',
        contentMarkdown: text,
        contentHash: hashContent(text),
        captureSource: 'wire_sse',
        capturedAt,
      },
      testDb.db
    ).id
  }

  function makeService(executor: (prompt: string, runId: string) => Promise<string>): SynthesisService {
    return new SynthesisService({
      db: testDb.db,
      settings: () => settings,
      emit: (event) => events.push(event),
      executorOverride: executor,
    })
  }

  it('runs a single-pass synthesis, persists sources and decorates the output', async () => {
    addMessage('chatgpt', 'alpha answer')
    addMessage('claude', 'beta answer')
    const service = makeService(async () => OUTPUT)

    const runId = service.start({ conversationId, turnId })
    await service.whenIdle()

    const run = service.getRun(runId)!
    expect(run.status).toBe('completed')
    expect(run.strategy).toBe('single_pass')
    expect(run.sources).toHaveLength(2)
    expect(new Set(run.sources.map((source) => source.label)).size).toBe(2)
    expect(run.output).toContain('## 4. 综合回答')
    expect(run.originalOutput).toBe(run.output)
    expect(run.prompt).toContain('What is the best answer?')
    expect(run.parsed?.finalAnswer).toContain('综合结论一')
    expect(run.parsed?.citationCoverage).toBe(1)
    expect(run.mode).toBe('balanced')

    const citations = testDb.db.prepare(
      'SELECT citation_label FROM synthesis_sources WHERE synthesis_id = ?'
    ).all(runId) as { citation_label: string }[]
    expect(citations).toHaveLength(2)
    expect(events.some((event) => event.type === 'completed')).toBe(true)
    expect(events.some((event) => event.type === 'status' && event.status === 'running')).toBe(true)
  })

  it('fails with NO_SOURCES when the turn has no assistant messages', () => {
    const service = makeService(async () => OUTPUT)
    expect(() => service.start({ conversationId, turnId })).toThrow('NO_SOURCES')
  })

  it('deduplicates identical answers', async () => {
    addMessage('chatgpt', 'same answer')
    addMessage('claude', 'same answer')
    const service = makeService(async () => OUTPUT)
    const runId = service.start({ conversationId, turnId })
    await service.whenIdle()
    expect(service.getRun(runId)?.sources).toHaveLength(1)
  })

  it('filters sources by messageIds', async () => {
    const first = addMessage('chatgpt', 'first')
    addMessage('claude', 'second')
    const service = makeService(async () => OUTPUT)
    const runId = service.start({ conversationId, turnId, messageIds: [first] })
    await service.whenIdle()
    const run = service.getRun(runId)!
    expect(run.sources).toHaveLength(1)
    expect(run.sources[0].messageId).toBe(first)
  })

  it('keeps only the most recent message per provider', async () => {
    addMessage('chatgpt', 'older answer', '2026-01-01T00:00:00.000Z')
    addMessage('chatgpt', 'newer answer', '2026-01-02T00:00:00.000Z')
    const service = makeService(async () => OUTPUT)
    const runId = service.start({ conversationId, turnId })
    await service.whenIdle()
    const run = service.getRun(runId)!
    expect(run.sources).toHaveLength(1)
    expect(run.sources[0].charCount).toBe('newer answer'.length)
  })

  it('does not write completion after dispose during shutdown', async () => {
    addMessage('chatgpt', 'alpha answer')
    let release!: (value: string) => void
    const gate = new Promise<string>((resolve) => {
      release = resolve
    })
    let started = false
    const service = makeService(async () => {
      started = true
      return gate
    })

    const runId = service.start({ conversationId, turnId })
    for (let i = 0; i < 20 && !started; i++) await new Promise((resolve) => setTimeout(resolve, 0))
    expect(started).toBe(true)
    service.dispose()
    release(OUTPUT)
    await service.whenIdle()

    const run = service.getRun(runId)!
    expect(run.status).not.toBe('completed')
    expect(run.output).toBeUndefined()
  })

  it('marks interrupted pending/running runs as failed on startup', async () => {
    addMessage('chatgpt', 'answer')
    const service = makeService(async () => OUTPUT)
    const runId = service.start({ conversationId, turnId })
    await service.whenIdle()
    // Simulate a crash by forcing a run back to running.
    testDb.db.prepare("UPDATE synthesis_runs SET status = 'running' WHERE id = ?").run(runId)
    expect(service.recoverInterruptedRuns()).toBe(1)
    expect(service.getRun(runId)?.status).toBe('failed')
    expect(service.getRun(runId)?.error).toBe('INTERRUPTED')
  })

  it('uses map-reduce when the budget is exceeded', async () => {
    addMessage('chatgpt', 'a'.repeat(100))
    addMessage('claude', 'b'.repeat(100))
    settings = {
      ...settings,
      synthesis: { ...settings.synthesis, maxInputTokens: 20 },
    }
    const prompts: string[] = []
    const service = makeService(async (prompt) => {
      prompts.push(prompt)
      return OUTPUT
    })

    const runId = service.start({ conversationId, turnId })
    await service.whenIdle()

    const run = service.getRun(runId)!
    expect(run.strategy).toBe('map_reduce')
    expect(prompts).toHaveLength(3)
    expect(prompts[0]).toContain('证据摘要')
    expect(prompts[2]).toContain('综合分析师')
    expect(run.status).toBe('completed')
  })

  it('records failures and emits an error event', async () => {
    addMessage('chatgpt', 'alpha answer')
    const service = makeService(async () => {
      throw new Error('EXECUTOR_BOOM')
    })
    const runId = service.start({ conversationId, turnId })
    await service.whenIdle()

    const run = service.getRun(runId)!
    expect(run.status).toBe('failed')
    expect(run.error).toBe('EXECUTOR_BOOM')
    expect(events.some((event) => event.type === 'error')).toBe(true)
  })

  it('edits output while preserving the original', async () => {
    addMessage('chatgpt', 'alpha answer')
    const service = makeService(async () => OUTPUT)
    const runId = service.start({ conversationId, turnId })
    await service.whenIdle()

    const edited = service.updateOutput(runId, '## 4. 综合回答\n编辑后的结论 [A]')
    expect(edited.output).toContain('编辑后的结论')
    expect(edited.originalOutput).toBe(OUTPUT)
    expect(edited.editedAt).toBeTruthy()
    expect(edited.parsed?.finalAnswer).toContain('编辑后的结论')
  })

  it('rejects unsupported web synthesizers before creating a run', () => {
    addMessage('chatgpt', 'alpha answer')
    const service = makeService(async () => OUTPUT)
    expect(() =>
      service.start({
        conversationId,
        turnId,
        executor: 'web',
        synthesizerProvider: 'moonshot',
      })
    ).toThrow('UNSUPPORTED_SYNTHESIZER')
  })
})
