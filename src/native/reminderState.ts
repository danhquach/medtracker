// Shared pieces of the Android dose reminders: storage keys, the localStorage helpers, the plugin
// loader and the queue every change to scheduled reminders runs through.
import { Capacitor } from '@capacitor/core'

export const CHANNEL = 'dose-reminders'
export const ACTION_TYPE = 'dose'
export const DAYS = 7
export const ENABLED_KEY = 'medtracker-reminders-on'
export const SNOOZES_KEY = 'medtracker-reminder-snoozes'
export const ACTIONS_KEY = 'medtracker-reminder-actions'
export const RUNG_KEY = 'medtracker-reminder-rung'
export const CHECK_KEY = 'medtracker-reminder-check'
// Renewed while it still covers a reminder set now for the last planned day (it lives 14 days).
export const CHECK_RENEW_MS = (DAYS + 1) * 86_400_000

// The plugin check, not just "native": the live-site app runs new web code on whatever APK is
// installed, and one without the plugin falls back to the web path instead of crashing.
export const isNativeApp = (): boolean => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('LocalNotifications')

/**
 * Window event after Taken/Snooze on a notification: once the tap is kept (show it with
 * `withKeptTaps`) and again once it was sent, so open screens reload.
 */
export const REMINDER_ACTED = 'medtracker:reminder-acted'

// Resolves to the module, never the plugin itself: awaiting a Capacitor plugin proxy calls its
// `.then`, which Capacitor treats as a native method and rejects.
export const plugin = () => import('@capacitor/local-notifications')

export function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}
export function write(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // storage unavailable: reminders still work for this run
  }
}

/** Snoozes made on this phone (reminder id -> until ms), past ones dropped. */
export function liveSnoozes(now: number): Record<number, number> {
  const all = read<Record<number, number>>(SNOOZES_KEY, {})
  return Object.fromEntries(Object.entries(all).filter(([, until]) => until > now))
}

/** Reminders this phone set (reminder id -> time), kept a day so their repeats survive a re-plan. */
export function liveRung(now: number): Record<number, number> {
  const all = read<Record<number, number>>(RUNG_KEY, {})
  return Object.fromEntries(Object.entries(all).filter(([, at]) => at > now - 86_400_000))
}

export const remindersEnabled = (): boolean => read(ENABLED_KEY, false)

let queue: Promise<void> = Promise.resolve()

/** Every change to scheduled reminders runs one at a time, in call order. */
export function enqueue(task: () => Promise<void>): Promise<void> {
  queue = queue.then(task, task)
  return queue
}
