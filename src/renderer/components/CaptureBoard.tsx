import { useEffect, useState } from 'react'
import ProviderIcon from './ProviderIcon'
import { useLang } from '../i18n/LangContext'
import { ts } from '../i18n/translations'
import { getProviderLabel } from '../utils/providerLabels'

import type { CaptureLifecycle, CaptureSlot, CaptureTurnView } from '../types/capture'

type Props = {
  turnId: string
  refreshKey?: number
  onSynthesis?: () => void
  synthesisEnabled?: boolean
}

const STATUS_LABEL_KEYS = {
  waiting: 'capture.status.waiting',
  capturing: 'capture.status.capturing',
  captured: 'capture.status.captured',
  manual: 'capture.status.manual',
  parse_failed: 'capture.status.parse_failed',
  missing: 'capture.status.missing',
} as const

export default function CaptureBoard({ turnId, refreshKey, onSynthesis, synthesisEnabled }: Props) {
  const { lang } = useLang()
  const [view, setView] = useState<CaptureTurnView | null>(null)
  const [error, setError] = useState('')
  const [localRefresh, setLocalRefresh] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setError('')
    window.electronAPI
      .captureListTurn(turnId)
      .then((res) => {
        if (cancelled) return
        if (res.success && res.data) setView(res.data.view)
        else setError(res.error || 'CAPTURE_LIST_FAILED')
      })
      .catch((err) => {
        if (!cancelled) setError(String(err))
      })
    return () => {
      cancelled = true
    }
  }, [turnId, refreshKey, localRefresh])

  async function handleOpen(slot: CaptureSlot) {
    setBusy(`open-${slot.provider}`)
    setError('')
    try {
      const res = await window.electronAPI.captureOpenThread(slot.provider, slot.threadUrl)
      if (!res.success) setError(res.error || 'OPEN_FAILED')
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(null)
    }
  }

  async function handlePaste(slot: CaptureSlot) {
    setBusy(`paste-${slot.provider}`)
    setError('')
    try {
      const res = await window.electronAPI.capturePaste({ turnId, provider: slot.provider })
      if (!res.success) setError(res.error || 'PASTE_FAILED')
      else setLocalRefresh((key) => key + 1)
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(null)
    }
  }

  async function handleDelete(slot: CaptureSlot) {
    if (!slot.messageId) return
    setBusy(`delete-${slot.provider}`)
    setError('')
    try {
      const res = await window.electronAPI.captureDelete(slot.messageId)
      if (!res.success) setError(res.error || 'DELETE_FAILED')
      else setLocalRefresh((key) => key + 1)
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(null)
    }
  }

  const slots = view?.slots ?? []
  const capturedCount = slots.filter(
    (slot) => slot.status === 'captured' || slot.status === 'manual'
  ).length

  function statusLabel(status: CaptureLifecycle): string {
    return ts(lang, STATUS_LABEL_KEYS[status])
  }

  function sourceLabel(source?: string): string {
    if (source === 'clipboard') return ts(lang, 'capture.source.manual')
    if (source === 'dom') return ts(lang, 'capture.source.dom')
    if (source === 'wire_sse' || source === 'wire_ws' || source === 'wire_json') {
      return ts(lang, 'capture.source.wire')
    }
    return ''
  }

  return (
    <div className="capture-board">
      <div className="capture-board-header">
        <div className="capture-board-title">
          {ts(lang, 'capture.title')}
          <span className="capture-board-count">
            {capturedCount}/{slots.length || 6}
          </span>
        </div>
        {onSynthesis && (
          <button
            className="capture-synthesize-btn"
            onClick={onSynthesis}
            disabled={capturedCount === 0 || synthesisEnabled === false}
            title={ts(lang, 'synthesis.open')}
          >
            {ts(lang, 'synthesis.button')}
          </button>
        )}
      </div>

      {error && <div className="capture-board-error">{error}</div>}

      <div className="capture-grid">
        {slots.map((slot) => {
          const busyKey = busy ?? ''
          const isBusy = busyKey.endsWith(`-${slot.provider}`)
          return (
            <div key={slot.provider} className={`capture-slot capture-status-${slot.status}`}>
              <div className="capture-slot-head">
                <ProviderIcon provider={slot.provider} size={14} />
                <span className="capture-slot-provider">{getProviderLabel(slot.provider, lang)}</span>
                <span
                  className={`capture-dot capture-dot-${slot.status}`}
                  title={statusLabel(slot.status)}
                />
              </div>

              <div className="capture-slot-status">
                {statusLabel(slot.status)}
                {slot.charCount != null && (
                  <span className="capture-slot-chars">
                    {slot.charCount.toLocaleString()} {ts(lang, 'capture.chars')}
                  </span>
                )}
              </div>
              {(slot.captureSource || slot.capturedAt) && (
                <div className="capture-slot-meta">
                  {sourceLabel(slot.captureSource)}
                  {slot.capturedAt && (
                    <span className="capture-slot-time">
                      {new Date(slot.capturedAt).toLocaleTimeString()}
                    </span>
                  )}
                </div>
              )}
              {slot.status === 'parse_failed' && (
                <div className="capture-slot-note">{ts(lang, 'capture.rawWaiting')}</div>
              )}

              <div className="capture-slot-actions">
                <button
                  className="capture-action-btn"
                  onClick={() => handleOpen(slot)}
                  disabled={isBusy}
                >
                  {ts(lang, 'capture.openThread')}
                </button>
                <button
                  className="capture-action-btn"
                  onClick={() => handlePaste(slot)}
                  disabled={isBusy}
                >
                  {ts(lang, 'capture.paste')}
                </button>
                {slot.messageId && (
                  <button
                    className="capture-action-btn capture-action-danger"
                    onClick={() => handleDelete(slot)}
                    disabled={isBusy}
                  >
                    {ts(lang, 'capture.delete')}
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {view && capturedCount === 0 && (
        <div className="capture-board-hint">{ts(lang, 'capture.emptyHint')}</div>
      )}
    </div>
  )
}
