// Reading: network-first with the cache as fallback, plus cache/outbox lookups.
import type { Cache, Store } from './store'
import { classify } from './syncErrors'
import { flush } from './syncFlush'
import { getStore, isOffline, state, stillSignedIn } from './syncState'
import { emit } from './syncStatus'

// What the server itself answered (not the cache), so a caller can tell fresh data from a fallback.
const served = new WeakSet<object>()
/** True when `v`, as returned by readThrough, came from the server just now rather than the cache. */
export const fromServer = (v: object): boolean => served.has(v)

/** Network-first read; the cache answers while changes are queued or the network is down. */
export async function readThrough<T>(
  fetch: () => Promise<T>,
  fromCache: (c: Cache) => T,
  intoCache: (c: Cache, v: T) => Cache,
): Promise<T> {
  let store: Store
  let userId: string
  try {
    ;({ store, userId } = await getStore())
  } catch {
    return fetch()
  }
  if (isOffline()) {
    const cache = await store.readCache()
    if (cache.profile !== null) {
      if (state.status.online) await emit({ online: false })
      return fromCache(cache)
    }
  }
  if (state.status.pending > 0 || (await store.list()).some((i) => i.state === 'pending')) {
    await flush()
    if ((await store.list()).some((i) => i.state === 'pending')) return fromCache(await store.readCache())
  }
  try {
    const v = await fetch()
    if (!(await stillSignedIn(userId))) return v // never cache one user's rows under another
    await store.writeCache(intoCache(await store.readCache(), v))
    if (typeof v === 'object' && v !== null) served.add(v)
    if (!state.status.online) await emit({ online: true })
    return v
  } catch (e) {
    const cache = await store.readCache()
    if (classify(e) !== 'network' || cache.profile === null) throw e
    await emit({ online: false })
    return fromCache(cache)
  }
}

/** The cached data for the signed-in user, or null when signed out. */
export async function snapshot(): Promise<Cache | null> {
  try {
    return await (await getStore()).store.readCache()
  } catch {
    return null
  }
}

export async function pendingCount(): Promise<number> {
  try {
    return (await (await getStore()).store.list()).filter((i) => i.state === 'pending').length
  } catch {
    return 0
  }
}
