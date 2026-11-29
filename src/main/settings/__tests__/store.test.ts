import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { DEFAULT_SETTINGS, loadSettings, mergeSettings, sanitizeSettingsPatch, saveSettings } from '../store'

describe('settings store', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorus-settings-'))
    file = path.join(dir, 'settings.json')
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('returns defaults when no file exists', () => {
    const { settings } = loadSettings(file)
    expect(settings).toEqual(DEFAULT_SETTINGS)
  })

  it('persists deep patches and reloads them', () => {
    const saved = saveSettings(file, {
      hotkey: 'CommandOrControl+Shift+8',
      synthesis: { ...DEFAULT_SETTINGS.synthesis, mode: 'critical', localModel: 'qwen3' },
    })

    expect(saved.hotkey).toBe('CommandOrControl+Shift+8')
    expect(saved.synthesis.mode).toBe('critical')
    expect(saved.synthesis.localModel).toBe('qwen3')
    expect(saved.synthesis.executor).toBe(DEFAULT_SETTINGS.synthesis.executor)

    expect(loadSettings(file).settings).toEqual(saved)
  })

  it('merges partial nested patches without dropping other fields', () => {
    const merged = mergeSettings(DEFAULT_SETTINGS, {
      synthesis: { mode: 'concise' },
    })
    expect(merged.synthesis.mode).toBe('concise')
    expect(merged.synthesis.localEndpoint).toBe(DEFAULT_SETTINGS.synthesis.localEndpoint)
  })

  it('sanitizes IPC patches to known keys and types', () => {
    const patch = sanitizeSettingsPatch({
      hotkey: 'CommandOrControl+Shift+8',
      maxBodyBytes: 'not a number',
      evil: true,
      synthesis: { mode: 'critical', localModel: 'qwen3', evil: 'x' },
    })
    expect(patch.hotkey).toBe('CommandOrControl+Shift+8')
    expect(patch.maxBodyBytes).toBeUndefined()
    expect((patch as Record<string, unknown>).evil).toBeUndefined()
    expect(patch.synthesis?.mode).toBe('critical')
    expect(patch.synthesis?.localModel).toBe('qwen3')
    expect((patch.synthesis as Record<string, unknown>).evil).toBeUndefined()
  })

  it('falls back to defaults and backs up corrupt JSON', () => {
    fs.writeFileSync(file, '{ broken json', 'utf8')
    const result = loadSettings(file)
    expect(result.settings).toEqual(DEFAULT_SETTINGS)
    expect(result.recoveredFrom).toBe(`${file}.bak`)
    expect(fs.existsSync(`${file}.bak`)).toBe(true)
  })
})
