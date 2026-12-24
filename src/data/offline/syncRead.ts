// Reading: network-first with the cache as fallback, plus cache/outbox lookups.
import type { Cache, Store } from './store'
import { classify } from './syncErrors'
import { flush } from './syncFlush'
import { getStore, isOffline, state, stillSignedIn } from './syncState'
import { dataChanged, emit } from './syncStatus'

// What the server itself answered (not the cache), so a caller can tell fresh data from a fallback.
const served = new WeakSet<object>()
/** True when `v`, as returned by readThrough, came from the server just now rather than the cache. */
export const fromServer = (v: object): boolean => served.has(v)

const MAX_ATTEMPTS = 3
const SERVER_WAIT_MS = 1000

/** The server isn't answering: until it does, reads give the saved data at once. */
export const markSlow = (): void => void (state.slow = true)

/** wait: hold out for the server's own answer (or its failure) instead of the saved data after a second. */
export type ReadOptions = { wait?: boolean }

/**
 * Network-first read; the cache answers while changes are queued, the network is down, or the server
 * takes over a second. In that last case the load goes on, and screens are told if it changes anything.
 */
export async function readThrough<T>(
  fetch: () => Promise<T>,
  fromCache: (c: Cache) => T,
  intoCache: (c: Cache, v: T) => Cache,
  opts: ReadOptions = {},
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
  const saved = (await store.readCache()).profile !== null
  const live = load(store, userId, fetch, fromCache, intoCache)
  if (!saved || opts.wait) return live // nothing to show instead, or not wanted
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = Symbol('late')
  const first = await Promise.race([live, new Promise<typeof late>((r) => (timer = setTimeout(() => r(late), state.slow ? 0 : SERVER_WAIT_MS)))])
  clearTimeout(timer)
  if (first !== late) return first
  state.slow = true
  const shown = fromCache(await store.readCache())
  void live
    .then(async () => {
      if (!(await stillSignedIn(userId))) return
      if (JSON.stringify(fromCache(await store.readCache())) !== JSON.stringify(shown)) await dataChanged()
    })
    .catch((e: unknown) => {
      // The screens already moved on with the saved data, so the status line says it may be old.
      console.error('background load failed', e)
      return emit(classify(e) === 'auth' ? { needsSignIn: true } : { outdated: true })
    })
  return shown
}

async function load<T>(
  store: Store,
  userId: string,
  fetch: () => Promise<T>,
  fromCache: (c: Cache) => T,
  intoCache: (c: Cache, v: T) => Cache,
): Promise<T> {
  const waiting = async () => (await store.list()).some((i) => i.state === 'pending')
  try {
    for (let attempt = 1; ; attempt++) {
      const rev = await store.rev() // before the look at the outbox: a change from here on is noticed below
      if (await waiting()) {
        await flush()
        if (await waiting()) return fromCache(await store.readCache())
      }
      const v = await fetch()
      state.slow = false
      if (!(await stillSignedIn(userId))) return v // never cache one user's rows under another
      if (await store.updateCacheIf(rev, (c) => intoCache(c, v))) {
        if (typeof v === 'object' && v !== null) served.add(v)
        if (!state.status.online || state.status.outdated) await emit({ online: true, outdated: false })
        return v
      }
      // Something changed while this loaded, so `v` may be from before it: read again.
      if (attempt === MAX_ATTEMPTS) {
        const cache = await store.readCache()
        return cache.profile === null ? v : fromCache(cache)
      }
    }
  } catch (e) {
    const cache = await store.readCache()
    if (classify(e) !== 'network' || cache.profile === null) throw e
    await emit({ online: false })
    return fromCache(cache)
  }
}

/** True when this device holds a copy of the signed-in user's data to show without the server. */
export const hasSavedData = async (): Promise<boolean> => !!(await snapshot())?.profile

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
