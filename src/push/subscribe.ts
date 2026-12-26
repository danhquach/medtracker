import { supabase } from '../lib/supabase'
import { enableReminders, forgetReminders, isNativeApp, nativeDeviceState, setRemindersEnabled } from '../native/reminders'

// In the Android app every function here manages on-phone reminders instead of web push.

export type DeviceState = 'on' | 'off' | 'denied' | 'unsupported'

const supported = () =>
  typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (b64url + '='.repeat((4 - (b64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(b64)
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

// Whose reminders this browser should have: set while they are on, cleared by turning them off or
// signing out. A lost subscription is only reconnected for this user, never for someone who didn't ask.
const WANTED_KEY = 'medtracker.push.user'

function setWanted(userId: string | null): void {
  try {
    if (userId) localStorage.setItem(WANTED_KEY, userId)
    else localStorage.removeItem(WANTED_KEY)
  } catch {
    // storage blocked: reminders still work, they just can't reconnect on their own
  }
}

// Counts turn-offs and sign-outs, so a check that started before one can't undo it when it finishes.
let forgets = 0

function forgetWanted(): void {
  forgets++
  setWanted(null)
}

/** Remembers the signed-in user, unless reminders were turned off or signed out since `since` was read. */
async function rememberWanted(since: number): Promise<void> {
  const userId = await currentUserId()
  if (since === forgets) setWanted(userId)
}

async function currentUserId(): Promise<string | null> {
  return (await supabase.auth.getSession()).data.session?.user.id ?? null
}

async function isWanted(): Promise<boolean> {
  try {
    const wanted = localStorage.getItem(WANTED_KEY)
    return wanted !== null && wanted === (await currentUserId())
  } catch {
    return false
  }
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration()
  return (await reg?.pushManager.getSubscription()) ?? null
}

export async function enablePushOnThisDevice(label: string): Promise<'ok' | 'denied' | 'unsupported'> {
  if (isNativeApp()) return enableReminders()
  if (!supported()) return 'unsupported'
  const since = forgets
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return 'denied'
  await subscribeAndClaim(label)
  await rememberWanted(since)
  return 'ok'
}

async function subscribeAndClaim(label: string, stillWanted?: () => Promise<boolean>): Promise<void> {
  const reg = await navigator.serviceWorker.ready
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(import.meta.env.VITE_VAPID_PUBLIC_KEY as string),
    }))
  const keys = sub.toJSON().keys
  if (!keys?.p256dh || !keys.auth) throw new Error('Push subscription is missing its keys')
  if (stillWanted && !(await stillWanted())) throw new Error('Reminders were turned off while reconnecting')
  const { error } = await supabase.rpc('claim_push_endpoint', {
    p_endpoint: sub.endpoint,
    p_p256dh: keys.p256dh,
    p_auth: keys.auth,
    p_label: label,
  })
  if (error) throw error
}

let reconnecting: Promise<void> | null = null

/** Replaces a subscription the browser dropped or the server pruned as dead. Concurrent callers share one run. */
function reconnect(): Promise<void> {
  reconnecting ??= (async () => {
    // Still held here but gone from the server: its endpoint is dead, so get a new one.
    await (await currentSubscription())?.unsubscribe()
    await subscribeAndClaim(deviceLabel(), isWanted)
  })().finally(() => (reconnecting = null))
  return reconnecting
}

/** Flips `enabled` on this browser's row. Turning on needs a subscription: use enablePushOnThisDevice first. */
export async function setDeviceEnabled(enabled: boolean): Promise<void> {
  if (isNativeApp()) return setRemindersEnabled(enabled)
  if (!supported()) return
  if (enabled) await rememberWanted(forgets)
  else forgetWanted()
  const sub = await currentSubscription()
  if (!sub) return
  const { error } = await supabase.from('push_subscriptions').update({ enabled }).eq('endpoint', sub.endpoint)
  if (error) throw error
}

/** Also reconnects reminders that were on but lost their subscription (iOS can drop it silently). */
export async function getDeviceState(): Promise<DeviceState> {
  if (isNativeApp()) return nativeDeviceState()
  if (!supported()) return 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  if (Notification.permission !== 'granted') return 'off'
  const since = forgets
  try {
    const sub = await currentSubscription()
    if (sub) {
      const { data, error } = await supabase
        .from('push_subscriptions')
        .select('enabled')
        .eq('endpoint', sub.endpoint)
        .maybeSingle()
      if (error) return 'off'
      if (data) {
        // Also covers devices turned on before this was remembered.
        if (data.enabled) await rememberWanted(since)
        else setWanted(null)
        return data.enabled ? 'on' : 'off'
      }
    }
    if (!(await isWanted())) return 'off'
    await reconnect()
    return 'on'
  } catch {
    return 'off'
  }
}

const REMOVE_TIMEOUT_MS = 3000

async function removeNow(): Promise<void> {
  await reconnecting?.catch(() => {}) // so a subscription being made right now is removed too
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = (await reg?.pushManager.getSubscription()) ?? null
  if (sub) {
    try {
      const { error } = await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint)
      if (error) console.error('could not delete push subscription row', error)
    } catch (e) {
      console.error('could not delete push subscription row', e)
    }
    // Always unsubscribe: the endpoint dies (410) and the server prunes the row even if the delete failed.
    try {
      await sub.unsubscribe()
    } catch (e) {
      console.error('could not unsubscribe', e)
    }
  }
  try {
    for (const n of (await reg?.getNotifications()) ?? []) n.close()
  } catch (e) {
    console.error('could not close notifications', e)
  }
}

/** Sign-out helper: forget this device while the session is still valid. Best-effort, never throws, ~3 s cap. */
export async function removeThisDeviceSubscription(timeoutMs = REMOVE_TIMEOUT_MS): Promise<void> {
  if (isNativeApp()) return forgetReminders().catch((e: unknown) => console.error('could not clear reminders', e))
  if (!supported()) return
  forgetWanted()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([removeNow(), new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)))])
  } catch (e) {
    console.error('could not remove push subscription', e)
  } finally {
    clearTimeout(timer)
  }
}

/** Short human label from the user agent, e.g. "Chrome on macOS". */
export function deviceLabel(ua: string = navigator.userAgent): string {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'device'
  return `${browser} on ${os}`
}
