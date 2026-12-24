// Sync status: recompute from the outbox and tell subscribers.
import { getStore, state, type SyncStatus } from './syncState'
import type { OutboxItem } from './store'

export async function emit(patch: Partial<SyncStatus> = {}): Promise<void> {
  let items: OutboxItem[] = []
  try {
    items = await (await getStore()).store.list()
  } catch {
    // signed out: nothing queued
  }
  state.status = {
    ...state.status,
    ...patch,
    dataVersion: state.dataVersion,
    pending: items.filter((i) => i.state === 'pending').length,
    failed: items.filter((i) => i.state === 'failed'),
  }
  for (const fn of state.listeners) fn(state.status)
}

/** Newer data than the screens were given is saved: they read it again (see useDataVersion). */
export function dataChanged(): Promise<void> {
  state.dataVersion++
  return emit()
}

export function subscribe(fn: (s: SyncStatus) => void): () => void {
  state.listeners.add(fn)
  fn(state.status)
  return () => state.listeners.delete(fn)
}

export function getStatus(): SyncStatus {
  return state.status
}
