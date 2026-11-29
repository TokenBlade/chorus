import { globalShortcut } from 'electron'

let registeredAccelerator: string | null = null

export type HotkeyHandler = () => void | Promise<void>

/**
 * Register the global capture hotkey. Failures are non-fatal: the app should
 * still start and the Capture Board paste button remains usable.
 */
export function registerCaptureHotkey(accelerator: string, handler: HotkeyHandler): boolean {
  if (!accelerator) return false
  if (registeredAccelerator === accelerator && globalShortcut.isRegistered(accelerator)) return true

  unregisterCaptureHotkey()
  try {
    const ok = globalShortcut.register(accelerator, () => {
      void Promise.resolve(handler()).catch((err) => {
        console.warn('[Hotkeys] Capture handler failed:', err)
      })
    })
    if (ok) {
      registeredAccelerator = accelerator
      console.log(`[Hotkeys] Registered ${accelerator}`)
    } else {
      console.warn(`[Hotkeys] Could not register ${accelerator} (already in use?)`)
    }
    return ok
  } catch (err) {
    console.warn(`[Hotkeys] Registration error for ${accelerator}:`, err)
    return false
  }
}

export function unregisterCaptureHotkey(): void {
  if (!registeredAccelerator) return
  try {
    globalShortcut.unregister(registeredAccelerator)
  } catch {
    // Nothing else to do during shutdown.
  }
  registeredAccelerator = null
}

export function unregisterAllHotkeys(): void {
  registeredAccelerator = null
  try {
    globalShortcut.unregisterAll()
  } catch {
    // Best effort during shutdown.
  }
}
