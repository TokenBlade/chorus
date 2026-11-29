import fs from 'fs'
import path from 'path'
import { DEFAULT_SETTINGS } from '../types/settings'
import type { AppSettings } from '../types/settings'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type SettingsPatch = {
  [K in keyof AppSettings]?: AppSettings[K] extends object
    ? Partial<AppSettings[K]>
    : AppSettings[K]
}

export function mergeSettings(base: AppSettings, patch: SettingsPatch): AppSettings {
  const merged: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    const current = (base as Record<string, unknown>)[key]
    if (isPlainObject(value) && isPlainObject(current)) {
      merged[key] = { ...current, ...value }
    } else {
      merged[key] = value
    }
  }
  return merged as AppSettings
}

export type LoadSettingsResult = {
  settings: AppSettings
  recoveredFrom?: string
}

export function loadSettings(filePath: string): LoadSettingsResult {
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as Partial<AppSettings>
    if (!isPlainObject(parsed)) {
      return { settings: { ...DEFAULT_SETTINGS } }
    }
    return { settings: mergeSettings(DEFAULT_SETTINGS, parsed) }
  } catch (err) {
    if (fs.existsSync(filePath) && (err as NodeJS.ErrnoException).code !== 'ENOENT') {
      const backup = `${filePath}.bak`
      try {
        fs.copyFileSync(filePath, backup)
      } catch {
        // Best-effort backup; defaults are still returned.
      }
      console.warn(`[Settings] Could not read ${filePath}; using defaults (backup: ${backup})`)
      return { settings: { ...DEFAULT_SETTINGS }, recoveredFrom: backup }
    }
    return { settings: { ...DEFAULT_SETTINGS } }
  }
}

export function saveSettings(filePath: string, patch: SettingsPatch): AppSettings {
  const current = loadSettings(filePath).settings
  const next = mergeSettings(current, patch)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
  fs.renameSync(tmp, filePath)
  return next
}

export { DEFAULT_SETTINGS }
export type { AppSettings }
