// Replaying the outbox: send pending ops in order, record each result, then refresh the cache.
import type { SyncStatus } from './syncState'
import { getStore, isOffline, state, stillSignedIn } from './syncState'
import { classify, type ErrorLike } from './syncErrors'
import { emit } from './syncStatus'
import { refresh, send } from './syncTransport'
import type { Store } from './store'

async function run(): Promise<void> {
  let store: Store
  let userId: string
  try {
    ;({ store, userId } = await getStore())
  } catch {
    return // signed out: nothing to send
  }
  if (isOffline()) {
    await emit({ online: false })
    return
  }
  await emit({ syncing: true })
  let sent = false
  let patch: Partial<SyncStatus> = { online: true, needsSignIn: false }
  // Re-read the outbox until nothing new is pending, so ops queued during this run go out with it.
  const tried = new Set<number>()
  let stop = false
  for (;;) {
    const batch = (await store.list()).filter((i) => i.state === 'pending' && !tried.has(i.seq))
    if (stop || batch.length === 0) break
    for (const item of batch) {
      tried.add(item.seq)
      if (!(await stillSignedIn(userId))) {
        await emit({ syncing: false })
        return
      }
      try {
        await send(item.op)
        await store.remove(item.seq)
        state.results.set(item.op.opId, { ok: true })
        sent = true
      } catch (e) {
        const kind = classify(e)
        if (kind === 'network' || kind === 'auth' || kind === 'retry') {
          // Stays pending, in order; the next flush tries again. 'retry' (5xx/429) isn't offline.
          if (kind === 'network') patch = { online: false }
          if (kind === 'auth') patch = { needsSignIn: true }
          stop = true
          break
        }
        await store.update({ ...item, state: 'failed', error: (e as ErrorLike).message ?? String(e), tries: item.tries + 1 })
        state.results.set(item.op.opId, { ok: false, error: e })
        sent = true
      }
    }
  }
  if (sent && (await stillSignedIn(userId))) {
    try {
      await refresh(store, userId)
    } catch (e) {
      if (classify(e) === 'network') patch = { online: false }
    }
  }
  await emit({ ...patch, syncing: false })
}

/** Sends pending ops in order. Concurrent calls share one run; other tabs wait on a lock. */
export function flush(): Promise<void> {
  if (state.running) return state.running
  let p: Promise<void> | null = null
  p = (async () => {
    try {
      const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
      await (locks ? locks.request('medtracker-sync', run) : run())
    } finally {
      if (state.running === p) state.running = null // a run abandoned by sign-out must not clear a newer one
    }
  })()
  state.running = p
  return p
}
