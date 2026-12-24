// Account and app lifecycle: dismissing failures, sign-out cleanup, and the triggers that flush.
import { currentUserId } from '../../lib/supabase'
import { deleteOtherStores, deleteStore } from './store'
import { flush } from './syncFlush'
import { getStore, state } from './syncState'
import { emit } from './syncStatus'

export async function dismissFailed(seq: number): Promise<void> {
  await (await getStore()).store.remove(seq)
  await emit()
}

/**
 * Forget a user's cache and outbox (default: the signed-in user). Call after sign-out was confirmed.
 * Waits up to `waitMs` for a running sync; a hung one is abandoned (deleting the database closes it).
 */
export async function resetForSignOut(forUserId?: string, waitMs = 5000): Promise<void> {
  state.resetting = true // first, before any await: no new run or store may start
  try {
    if (state.running) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([state.running.catch(() => undefined), new Promise<void>((r) => (timer = setTimeout(r, waitMs)))])
      clearTimeout(timer)
      state.running = null
    }
    let userId: string
    try {
      userId = forUserId ?? state.current?.userId ?? (await currentUserId())
    } catch {
      return
    }
    if (state.current?.userId === userId) {
      ;(await state.current.store).close()
      state.current = null
    }
    await deleteStore(userId)
  } finally {
    state.resetting = false
  }
  state.status = { ...state.status, pending: 0, failed: [], needsSignIn: false, outdated: false }
  for (const fn of state.listeners) fn(state.status)
}

/**
 * Deletes offline data other users left on this device (e.g. a session that expired, then someone
 * else signed in). Their unsynced changes can't be sent by this user anyway.
 */
export async function forgetOtherUsers(): Promise<void> {
  await deleteOtherStores(await currentUserId())
}

/** Flush now, when the connection returns, and when the app comes back to the foreground. */
export function startSyncTriggers(): () => void {
  const kick = () => void flush().catch((e: unknown) => console.error('sync failed', e))
  const onVisible = () => document.visibilityState === 'visible' && kick()
  const onOffline = () => void emit({ online: false })
  window.addEventListener('online', kick)
  window.addEventListener('offline', onOffline)
  document.addEventListener('visibilitychange', onVisible)
  kick()
  return () => {
    window.removeEventListener('online', kick)
    window.removeEventListener('offline', onOffline)
    document.removeEventListener('visibilitychange', onVisible)
  }
}
