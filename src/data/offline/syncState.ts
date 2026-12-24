// The one home of the offline sync's module-level state, plus the signed-in store/user helpers that read it.
import { currentUserId } from '../../lib/supabase'
import { openStore, type OutboxItem, type Store } from './store'

export type SyncStatus = { online: boolean; syncing: boolean; pending: number; failed: OutboxItem[]; needsSignIn: boolean; dataVersion: number; outdated: boolean }

export const state: {
  current: { userId: string; store: Promise<Store> } | null
  status: SyncStatus
  listeners: Set<(s: SyncStatus) => void>
  results: Map<string, { ok: true } | { ok: false; error: unknown }>
  running: Promise<void> | null
  resetting: boolean
  queued: number // ops submitted by this tab so far
  slow: boolean // the server isn't answering: reads use the saved data at once and update later
  dataVersion: number
} = {
  current: null,
  status: { online: typeof navigator === 'undefined' || navigator.onLine, syncing: false, pending: 0, failed: [], needsSignIn: false, dataVersion: 0, outdated: false },
  listeners: new Set(),
  results: new Map(),
  running: null,
  resetting: false,
  queued: 0,
  slow: false,
  dataVersion: 0,
}

export async function getStore(): Promise<{ userId: string; store: Store }> {
  if (state.resetting) throw new Error('Signing out')
  const userId = await currentUserId()
  if (state.resetting) throw new Error('Signing out')
  if (state.current?.userId !== userId) {
    if (state.current) void state.current.store.then((s) => s.close())
    // Deleted elsewhere (sign-out in another tab): drop the dead connection so the next call reopens.
    const opened: Promise<Store> = openStore(userId, () => {
      if (state.current?.store === opened) state.current = null
    })
    state.current = { userId, store: opened }
  }
  return { userId, store: await state.current.store }
}

/** True while `userId` is still the signed-in user (a run must never send one user's ops as another). */
export async function stillSignedIn(userId: string): Promise<boolean> {
  try {
    return (await currentUserId()) === userId
  } catch {
    return false
  }
}

/** The browser knows it has no connection (airplane mode, no network): don't even try. */
export const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false
