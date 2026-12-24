// Replaying the outbox: send pending ops in order, record each result, then refresh the cache.
import type { SyncStatus } from './syncState'
import { getStore, isOffline, state, stillSignedIn } from './syncState'
import { classify, type ErrorLike } from './syncErrors'
import { emit } from './syncStatus'
import { refresh, send } from './syncTransport'
import type { Store } from './store'

/** One pass over the outbox. False when it ended early (no connection, signed out): what is left waits for the next flush. */
async function run(): Promise<boolean> {
  let store: Store
  let userId: string
  try {
    ;({ store, userId } = await getStore())
  } catch {
    return false // signed out: nothing to send
  }
  if (isOffline()) {
    await emit({ online: false })
    return false
  }
  await emit({ syncing: true })
  let unrefreshed = false
  let patch: Partial<SyncStatus> = { online: true, needsSignIn: false }
  // Re-read the outbox until nothing new is pending, so ops queued during this run (its refresh too) go out with it.
  const tried = new Set<number>()
  let stop = false
  for (;;) {
    const batch = stop ? [] : (await store.list()).filter((i) => i.state === 'pending' && !tried.has(i.seq))
    if (batch.length === 0) {
      if (!unrefreshed || !(await stillSignedIn(userId))) break
      unrefreshed = false
      try {
        await refresh(store, userId)
      } catch (e) {
        if (classify(e) === 'network') patch = { online: false }
        break
      }
      continue
    }
    for (const item of batch) {
      tried.add(item.seq)
      if (!(await stillSignedIn(userId))) {
        await emit({ syncing: false })
        return false
      }
      try {
        await send(item.op)
        await store.remove(item.seq)
        state.results.set(item.op.opId, { ok: true })
        unrefreshed = true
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
        unrefreshed = true
      }
    }
  }
  await emit({ ...patch, syncing: false })
  return !stop && patch.online !== false
}

/** Sends pending ops in order. Concurrent calls share one run; other tabs wait on a lock. */
export function flush(): Promise<void> {
  if (state.running) return state.running
  let p: Promise<void> | null = null
  p = (async () => {
    try {
      const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
      const once = async () => !!(await (locks ? locks.request('medtracker-sync', run) : run()))
      // An op queued after the run's last look at the outbox: its submit was handed this promise, so go round again.
      let seen: number
      do seen = state.queued
      while ((await once()) && state.queued !== seen && state.running === p)
    } finally {
      if (state.running === p) state.running = null // a run abandoned by sign-out must not clear a newer one
    }
  })()
  state.running = p
  return p
}
