import { useEffect, useMemo, useState } from 'react'
import MarkdownRenderer from './MarkdownRenderer'
import { useLang } from '../i18n/LangContext'
import { ts } from '../i18n/translations'
import type {
  SynthesisEvent,
  SynthesisExecutor,
  SynthesisMode,
  SynthesisRunView,
} from '../types/synthesis'

type Props = {
  conversationId: string
  turnId: string
  question: string
  onClose: () => void
}

const WEB_PROVIDERS = ['chatgpt', 'claude', 'gemini'] as const

export default function SynthesisPanel({ conversationId, turnId, question, onClose }: Props) {
  const { lang } = useLang()
  const [runs, setRuns] = useState<SynthesisRunView[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [executor, setExecutor] = useState<SynthesisExecutor>('local')
  const [provider, setProvider] = useState<string>('claude')
  const [mode, setMode] = useState<SynthesisMode>('balanced')
  const [generating, setGenerating] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [copyFeedback, setCopyFeedback] = useState(false)

  const turnRuns = useMemo(() => runs.filter((run) => run.turnId === turnId), [runs, turnId])
  const activeRun = useMemo(
    () => turnRuns.find((run) => run.id === activeId) ?? turnRuns[0],
    [turnRuns, activeId]
  )

  async function refresh(preferredId?: string) {
    const res = await window.electronAPI.synthesisList(conversationId)
    if (res.success && res.data) {
      setRuns(res.data.runs)
      const runsForTurn = res.data.runs.filter((run) => run.turnId === turnId)
      const next = preferredId
        ? runsForTurn.find((run) => run.id === preferredId)
        : runsForTurn[0]
      if (next) setActiveId(next.id)
    } else if (!res.success) {
      setError(res.error || 'SYNTHESIS_LIST_FAILED')
    }
    setLoading(false)
  }

  useEffect(() => {
    void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, turnId])

  // Honor the settings defaults instead of hardcoding UI-only ones.
  useEffect(() => {
    void (async () => {
      try {
        const res = await window.electronAPI.settingsGet()
        const settings = res.data?.settings as
          | {
              synthesis?: {
                executor?: SynthesisExecutor
                synthesizerProvider?: string
                mode?: SynthesisMode
              }
            }
          | undefined
        const synthesis = settings?.synthesis
        if (!synthesis) return
        if (synthesis.executor === 'web' || synthesis.executor === 'local') {
          setExecutor(synthesis.executor)
        }
        if (synthesis.synthesizerProvider && (WEB_PROVIDERS as readonly string[]).includes(synthesis.synthesizerProvider)) {
          setProvider(synthesis.synthesizerProvider)
        }
        if (
          synthesis.mode === 'balanced' ||
          synthesis.mode === 'concise' ||
          synthesis.mode === 'critical'
        ) {
          setMode(synthesis.mode)
        }
      } catch {
        // Keep UI defaults if settings cannot be read.
      }
    })()
  }, [])

  useEffect(() => {
    function handleEvent(event: SynthesisEvent) {
      if (event.type === 'status' && event.status === 'running') {
        setGenerating(true)
        void refresh(activeId ?? undefined)
        return
      }
      if (event.type === 'completed' || event.type === 'error') {
        setGenerating(false)
        if (event.type === 'error') setError(event.error)
        void refresh(event.synthesisId)
      }
    }
    window.electronAPI.onSynthesisEvent(handleEvent)
    return () => {
      window.electronAPI.removeSynthesisEventListeners()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, conversationId, turnId])

  useEffect(() => {
    if (activeRun) {
      setDraft(activeRun.output ?? '')
      setEditing(false)
    }
  }, [activeRun?.id, activeRun?.output])

  useEffect(() => {
    if (!activeRun) return
    if (activeRun.status === 'running' || activeRun.status === 'pending') {
      setGenerating(true)
    } else if (activeRun.status === 'completed' || activeRun.status === 'failed') {
      setGenerating(false)
    }
  }, [activeRun?.status])

  async function handleGenerate() {
    setError('')
    setGenerating(true)
    try {
      const res = await window.electronAPI.synthesisRun({
        conversationId,
        turnId,
        executor,
        synthesizerProvider: provider,
        mode,
      })
      if (!res.success || !res.data) {
        setError(res.error || 'SYNTHESIS_FAILED')
        setGenerating(false)
        return
      }
      setActiveId(res.data.synthesisId)
      await refresh(res.data.synthesisId)
    } catch (err) {
      setError(String(err))
      setGenerating(false)
    }
  }

  async function handleCopy() {
    if (!activeRun?.output) return
    await navigator.clipboard.writeText(activeRun.output)
    setCopyFeedback(true)
    setTimeout(() => setCopyFeedback(false), 1500)
  }

  function handleExport() {
    if (!activeRun?.output) return
    const blob = new Blob([activeRun.output], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `synthesis-${activeRun.id.slice(0, 8)}.md`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  async function handleSaveEdit() {
    if (!activeRun) return
    setError('')
    try {
      const res = await window.electronAPI.synthesisUpdate({ id: activeRun.id, output: draft })
      if (!res.success) {
        setError(res.error || 'SYNTHESIS_UPDATE_FAILED')
        return
      }
      setEditing(false)
      await refresh(activeRun.id)
    } catch (err) {
      setError(String(err))
    }
  }

  function renderSection(key: keyof NonNullable<SynthesisRunView['parsed']>, title: string) {
    const value = activeRun?.parsed?.[key]
    if (typeof value !== 'string' || !value.trim()) return null
    return (
      <details className="synthesis-section" open key={key}>
        <summary>{title}</summary>
        <div className="synthesis-section-body">
          <MarkdownRenderer content={value} />
        </div>
      </details>
    )
  }

  const parsed = activeRun?.parsed
  const hasParsedSections =
    !!parsed &&
    !!(
      parsed.consensus ||
      parsed.disagreements ||
      parsed.uniqueInsights ||
      parsed.finalAnswer ||
      parsed.uncertainties
    )

  return (
    <section className="synthesis-panel">
      <div className="synthesis-header">
        <div>
          <div className="synthesis-title">{ts(lang, 'synthesis.panelTitle')}</div>
          <div className="synthesis-question" title={question}>
            {question}
          </div>
        </div>
        <button className="synthesis-close" onClick={onClose} title={ts(lang, 'synthesis.close')}>
          ×
        </button>
      </div>

      <div className="synthesis-controls">
        <label>
          {ts(lang, 'synthesis.executor')}
          <select
            value={executor}
            onChange={(event) => setExecutor(event.target.value as SynthesisExecutor)}
            disabled={generating}
          >
            <option value="web">{ts(lang, 'synthesis.executor.web')}</option>
            <option value="local">{ts(lang, 'synthesis.executor.local')}</option>
            <option value="api" disabled>
              {ts(lang, 'synthesis.executor.api')}
            </option>
          </select>
        </label>

        <label>
          {ts(lang, 'synthesis.provider')}
          <select
            value={provider}
            onChange={(event) => setProvider(event.target.value)}
            disabled={generating || executor !== 'web'}
          >
            {WEB_PROVIDERS.map((id) => (
              <option value={id} key={id}>
                {id === 'chatgpt' ? 'ChatGPT' : id === 'claude' ? 'Claude' : 'Gemini'}
              </option>
            ))}
          </select>
        </label>

        <label>
          {ts(lang, 'synthesis.mode')}
          <select
            value={mode}
            onChange={(event) => setMode(event.target.value as SynthesisMode)}
            disabled={generating}
          >
            <option value="balanced">{ts(lang, 'synthesis.mode.balanced')}</option>
            <option value="concise">{ts(lang, 'synthesis.mode.concise')}</option>
            <option value="critical">{ts(lang, 'synthesis.mode.critical')}</option>
          </select>
        </label>

        <button className="synthesis-generate" onClick={handleGenerate} disabled={generating}>
          {generating ? ts(lang, 'synthesis.generating') : ts(lang, 'synthesis.generate')}
        </button>
      </div>

      {executor === 'web' && generating && (
        <div className="synthesis-lock-hint">{ts(lang, 'synthesis.lockHint')}</div>
      )}

      {error && <div className="synthesis-error">{error}</div>}

      {turnRuns.length > 1 && (
        <div className="synthesis-history">
          <label>
            {ts(lang, 'synthesis.history')}
            <select value={activeRun?.id ?? ''} onChange={(event) => setActiveId(event.target.value)}>
              {turnRuns.map((run) => (
                <option key={run.id} value={run.id}>
                  {new Date(run.createdAt).toLocaleString()} · {run.strategy} · {run.status}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {loading && <div className="synthesis-empty">{ts(lang, 'synthesis.loading')}</div>}

      {!loading && !activeRun && !generating && (
        <div className="synthesis-empty">{ts(lang, 'synthesis.noRun')}</div>
      )}

      {activeRun && (
        <div className="synthesis-run">
          <div className="synthesis-meta">
            <span className={`synthesis-status synthesis-status-${activeRun.status}`}>
              {activeRun.status}
            </span>
            <span>{activeRun.strategy === 'map_reduce' ? 'map-reduce' : 'single-pass'}</span>
            <span>
              {activeRun.sources.length} {ts(lang, 'synthesis.sources')}
            </span>
            {parsed && (
              <span>
                {ts(lang, 'synthesis.coverage')}: {Math.round(parsed.citationCoverage * 100)}%
              </span>
            )}
          </div>

          {activeRun.sources.length > 0 && activeRun.sources.length < 2 && (
            <div className="synthesis-hint">{ts(lang, 'synthesis.lowSources')}</div>
          )}

          {(activeRun.status === 'pending' || activeRun.status === 'running') && (
            <div className="synthesis-progress">{ts(lang, 'synthesis.running')}</div>
          )}

          {activeRun.status === 'failed' && (
            <div className="synthesis-error">{activeRun.error || 'SYNTHESIS_FAILED'}</div>
          )}

          {activeRun.status === 'completed' && activeRun.output && (
            <>
              {editing ? (
                <div className="synthesis-editor">
                  <textarea
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    rows={18}
                  />
                  <div className="synthesis-editor-actions">
                    <button onClick={handleSaveEdit}>{ts(lang, 'synthesis.save')}</button>
                    <button onClick={() => setEditing(false)}>{ts(lang, 'synthesis.cancel')}</button>
                  </div>
                </div>
              ) : hasParsedSections ? (
                <div className="synthesis-sections">
                  {renderSection('consensus', ts(lang, 'synthesis.consensus'))}
                  {renderSection('disagreements', ts(lang, 'synthesis.disagreements'))}
                  {renderSection('uniqueInsights', ts(lang, 'synthesis.uniqueInsights'))}
                  {renderSection('finalAnswer', ts(lang, 'synthesis.finalAnswer'))}
                  {renderSection('uncertainties', ts(lang, 'synthesis.uncertainties'))}
                </div>
              ) : (
                <div className="synthesis-raw">
                  <div className="synthesis-raw-hint">{ts(lang, 'synthesis.rawFallback')}</div>
                  <MarkdownRenderer content={activeRun.output} />
                </div>
              )}
            </>
          )}

          {activeRun.sources.length > 0 && (
            <div className="synthesis-sources">
              <span className="synthesis-sources-label">{ts(lang, 'synthesis.citations')}</span>
              {activeRun.sources.map((source) => (
                <button
                  key={`${source.label}-${source.messageId}`}
                  className="synthesis-source-chip"
                  title={source.threadUrl}
                  onClick={() =>
                    window.electronAPI.captureOpenThread(source.provider, source.threadUrl)
                  }
                >
                  <span className="synthesis-source-label">[{source.label}]</span>
                  {source.provider}
                  <span className="synthesis-source-chars">{source.charCount}</span>
                </button>
              ))}
            </div>
          )}

          <div className="synthesis-actions">
            <button onClick={handleCopy} disabled={!activeRun.output}>
              {copyFeedback ? ts(lang, 'synthesis.copied') : ts(lang, 'synthesis.copy')}
            </button>
            <button onClick={handleExport} disabled={!activeRun.output}>
              {ts(lang, 'synthesis.export')}
            </button>
            <button
              onClick={() => {
                setDraft(activeRun.output ?? '')
                setEditing(true)
              }}
              disabled={!activeRun.output}
            >
              {ts(lang, 'synthesis.edit')}
            </button>
            <button onClick={handleGenerate} disabled={generating}>
              {ts(lang, 'synthesis.regenerate')}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
