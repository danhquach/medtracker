// Per-user IndexedDB: the last-known server data (cache) and the queue of changes not yet sent (outbox).
import type { DoseEvent, Medication, Profile, Schedule } from '../../lib/types'
import type { Op } from './ops'

export type Cache = { meds: Medication[]; schedules: Schedule[]; doses: DoseEvent[]; profile: Profile | null }
export type OutboxItem = { seq: number; op: Op; state: 'pending' | 'failed'; error?: string; tries: number }

export interface Store {
  readCache(): Promise<Cache>
  writeCache(c: Cache): Promise<void>
  /** Read-change-write in one transaction, so overlapping writers never lose each other's part. */
  updateCache(change: (c: Cache, pending: Op[]) => Cache): Promise<void>
  /** As updateCache, but does nothing and returns false if a change was made since `rev` was read. */
  updateCacheIf(rev: number, change: (c: Cache) => Cache): Promise<boolean>
  /** Applies `op` to the cache and queues it, both or neither. */
  apply(op: Op, change: (c: Cache) => Cache): Promise<void>
  /** Counts the changes made on this device (in any tab). */
  rev(): Promise<number>
  bumpRev(): Promise<void>
  enqueue(op: Op): Promise<number>
  list(): Promise<OutboxItem[]>
  update(item: OutboxItem): Promise<void>
  remove(seq: number): Promise<void>
  clear(): Promise<void>
  close(): void
}

export const emptyCache = (): Cache => ({ meds: [], schedules: [], doses: [], profile: null })

const PREFIX = 'medtracker-offline-'
const dbName = (userId: string) => `${PREFIX}${userId}`

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}

/** `onClosed` runs when another tab deletes this database and the connection is closed for it. */
export async function openStore(userId: string, onClosed?: () => void): Promise<Store> {
  const open = indexedDB.open(dbName(userId), 1)
  open.onupgradeneeded = () => {
    open.result.createObjectStore('cache')
    open.result.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true })
  }
  const db = await req(open)
  db.onversionchange = () => {
    db.close() // a sign-out deleting this database must never be blocked
    onClosed?.()
  }
  const tx = (name: 'cache' | 'outbox', mode: IDBTransactionMode = 'readonly') => db.transaction(name, mode).objectStore(name)
  // One transaction: the browser runs these one after another, across tabs too. Resolves once saved.
  async function atomic<T>(work: (cache: IDBObjectStore, outbox: IDBObjectStore) => Promise<T>): Promise<T> {
    const t = db.transaction(['cache', 'outbox'], 'readwrite')
    const saved = new Promise<void>((resolve, reject) => {
      t.oncomplete = () => resolve()
      t.onabort = () => reject(t.error ?? new Error('Could not save on this device'))
    })
    saved.catch(() => {}) // reported below
    try {
      const v = await work(t.objectStore('cache'), t.objectStore('outbox'))
      await saved
      return v
    } catch (e) {
      try {
        t.abort()
      } catch {
        // already over
      }
      throw e
    }
  }
  const cacheIn = async (s: IDBObjectStore) => ((await req(s.get('snapshot'))) as Cache | undefined) ?? emptyCache()
  const revIn = async (s: IDBObjectStore) => ((await req(s.get('rev'))) as number | undefined) ?? 0
  const bump = async (s: IDBObjectStore) => void (await req(s.put((await revIn(s)) + 1, 'rev')))
  return {
    updateCache: (change) =>
      atomic(async (cache, outbox) => {
        const pending = ((await req(outbox.getAll())) as OutboxItem[]).filter((i) => i.state === 'pending').map((i) => i.op)
        await req(cache.put(change(await cacheIn(cache), pending), 'snapshot'))
      }),
    updateCacheIf: (rev, change) =>
      atomic(async (cache) => {
        if ((await revIn(cache)) !== rev) return false
        await req(cache.put(change(await cacheIn(cache)), 'snapshot'))
        return true
      }),
    apply: (op, change) =>
      atomic(async (cache, outbox) => {
        await req(cache.put(change(await cacheIn(cache)), 'snapshot'))
        await bump(cache)
        await req(outbox.add({ op, state: 'pending', tries: 0 }))
      }),
    rev: () => revIn(tx('cache')),
    bumpRev: () => atomic((cache) => bump(cache)),
    readCache: () => cacheIn(tx('cache')),
    writeCache: async (c) => void (await req(tx('cache', 'readwrite').put(c, 'snapshot'))),
    enqueue: async (op) => (await req(tx('outbox', 'readwrite').add({ op, state: 'pending', tries: 0 }))) as number,
    list: async () => (await req(tx('outbox').getAll())) as OutboxItem[],
    update: async (item) => void (await req(tx('outbox', 'readwrite').put(item))),
    remove: async (seq) => void (await req(tx('outbox', 'readwrite').delete(seq))),
    clear: async () => {
      const t = db.transaction(['cache', 'outbox'], 'readwrite')
      t.objectStore('cache').clear()
      t.objectStore('outbox').clear()
      await new Promise<void>((resolve, reject) => {
        t.oncomplete = () => resolve()
        t.onerror = () => reject(t.error)
      })
    },
    close: () => db.close(),
  }
}

export async function deleteStore(userId: string): Promise<void> {
  await req(indexedDB.deleteDatabase(dbName(userId)))
}

/** Deletes every user's offline store except `keepUserId`'s (left behind by an expired or abandoned session). */
export async function deleteOtherStores(keepUserId: string): Promise<void> {
  if (typeof indexedDB.databases !== 'function') return
  const keep = dbName(keepUserId)
  for (const { name } of await indexedDB.databases()) {
    if (name?.startsWith(PREFIX) && name !== keep) await req(indexedDB.deleteDatabase(name))
  }
}
