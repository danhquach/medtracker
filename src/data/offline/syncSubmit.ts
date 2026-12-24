// Writing: apply an op locally, queue it, and try to send it.
import { applyLocal, type Op } from './ops'
import type { Cache } from './store'
import { getStore, state } from './syncState'
import { flush } from './syncFlush'
import { emit } from './syncStatus'

/**
 * Applies `op` locally, queues it and tries to send it. Returns `localResult` of the cache
 * afterwards (the server's data when it synced). Throws if the server rejected this op within
 * waitMs; a later rejection shows up in the failed list instead.
 */
export async function submit<T>(op: Op, localResult: (c: Cache) => T, waitMs = 3000): Promise<T> {
  const { store } = await getStore()
  await store.apply(op, (c) => applyLocal(c, op, Date.now()))
  state.queued++ // a run that is about to end goes round again for it
  await emit()
  // A slow server doesn't hold up the screen: past waitMs the change stays queued and keeps syncing.
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([flush(), new Promise<void>((r) => (timer = setTimeout(r, waitMs)))])
  clearTimeout(timer)
  const r = state.results.get(op.opId)
  state.results.delete(op.opId)
  if (r && !r.ok) {
    const failed = (await store.list()).find((i) => i.op.opId === op.opId)
    if (failed) await store.remove(failed.seq) // the caller shows this error itself
    await emit()
    throw r.error
  }
  return localResult(await store.readCache())
}

/** Call after changing server data without an op (e.g. a snooze): a load already under way is read again. */
export async function serverChanged(): Promise<void> {
  try {
    await (await getStore()).store.bumpRev()
  } catch {
    // signed out: nothing is cached
  }
}
