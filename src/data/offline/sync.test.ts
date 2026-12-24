import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DoseEvent, Medication, Profile, Schedule } from '../../lib/types'
import type { Op } from './ops'

const rpc = vi.hoisted(() => vi.fn())
const del = vi.hoisted(() => vi.fn())
const select = vi.hoisted(() => vi.fn())
const gte = vi.hoisted(() => vi.fn())
const user = vi.hoisted(() => ({ id: '' }))
vi.mock('../../lib/supabase', () => ({
  currentUserId: () => Promise.resolve(user.id),
  supabase: {
    rpc,
    from: (table: string) => ({
      delete: () => ({ eq: (_c: string, id: string) => del(id) }),
      select: () => {
        const q = { eq: () => q, gte: (c: string, v: string) => (gte(c, v), q), lt: () => q, order: () => q, single: () => q, then: (ok: (v: unknown) => unknown, err: (e: unknown) => unknown) => select(table).then(ok, err) }
        return q
      },
    }),
  },
}))

type Sync = typeof import('./sync')
type StoreMod = typeof import('./store')
let sync: Sync
let store: StoreMod

const profile = { user_id: 'u', time_zone: 'America/Toronto' } as Profile
const med = (stock: number) => ({ id: 'm1', user_id: 'u', name: 'A', units_per_dose: 1, stock, paused: false }) as Medication
const ok = (data: unknown) => Promise.resolve({ data, error: null })
const offline = () => Promise.resolve({ data: null, error: new TypeError('Failed to fetch') })
const addStock = (n: number, qty = 1): Op => ({ opId: `op${n}`, at: new Date().toISOString(), kind: 'addStock', medId: 'm1', qty })

/** Server tables the mocked selects return after a flush. */
let server: { medications: unknown[]; schedules: unknown[]; profiles: unknown; dose_events: unknown[] }

beforeEach(async () => {
  vi.resetModules()
  user.id = crypto.randomUUID()
  rpc.mockReset()
  del.mockReset()
  server = { medications: [med(10)], schedules: [], profiles: profile, dose_events: [] }
  select.mockReset()
  select.mockImplementation((t: keyof typeof server) => ok(server[t]))
  sync = await import('./sync')
  store = await import('./store')
  const s = await store.openStore(user.id)
  await s.writeCache({ meds: [med(10)], schedules: [], doses: [], profile })
  s.close()
})

const outbox = async () => {
  const s = await store.openStore(user.id)
  const items = await s.list()
  s.close()
  return items
}
const stockOf = (c: { meds: Medication[] }) => c.meds[0]?.stock

describe('sync engine', () => {
  it('submit online returns server result and empties outbox', async () => {
    rpc.mockImplementation(() => ((server.medications = [med(15)]), ok(15)))
    expect(await sync.submit(addStock(1, 5), stockOf)).toBe(15)
    expect(rpc).toHaveBeenCalledWith('add_stock', { p_med: 'm1', p_qty: 5, p_op: 'op1' })
    expect(await outbox()).toEqual([])
  })

  it('submit offline returns local result and keeps op pending', async () => {
    rpc.mockImplementation(offline)
    expect(await sync.submit(addStock(1, 5), stockOf)).toBe(15)
    expect((await outbox()).map((i) => [i.op.opId, i.state])).toEqual([['op1', 'pending']])
  })

  // MT-198: the shape supabase-js gives a request Safari could not send.
  const safari = () => Promise.resolve({ data: null, error: { message: 'TypeError: Load failed', details: '', hint: '', code: '' }, status: 0 })

  it('submit keeps the op pending when Safari loses the connection', async () => {
    rpc.mockImplementation(safari)
    expect(await sync.submit(addStock(1, 5), stockOf)).toBe(15)
    expect((await outbox()).map((i) => [i.op.opId, i.state])).toEqual([['op1', 'pending']])
    expect(sync.getStatus().online).toBe(false)
    rpc.mockReset()
    rpc.mockImplementation(() => ok(1))
    await sync.flush()
    expect(await outbox()).toEqual([])
  })

  it('readThrough falls back to cache when Safari loses the connection', async () => {
    const fetch = () => safari().then(({ error }) => Promise.reject(error))
    const meds = await sync.readThrough<Medication[]>(fetch, (c) => c.meds, (c, v) => ({ ...c, meds: v }))
    expect(stockOf({ meds })).toBe(10)
  })

  it('flush sends ops in order', async () => {
    rpc.mockImplementation(offline)
    for (const n of [1, 2, 3]) await sync.submit(addStock(n), stockOf)
    rpc.mockReset()
    rpc.mockImplementation(() => ok(1))
    await sync.flush()
    expect(rpc.mock.calls.map((c) => c[1].p_op)).toEqual(['op1', 'op2', 'op3'])
    expect(await outbox()).toEqual([])
  })

  it('network error stops flush and keeps order', async () => {
    rpc.mockImplementation(offline)
    for (const n of [1, 2]) await sync.submit(addStock(n), stockOf)
    rpc.mockReset()
    rpc.mockImplementationOnce(() => ok(1)).mockImplementation(offline)
    await sync.flush()
    expect((await outbox()).map((i) => i.op.opId)).toEqual(['op2'])
  })

  it('permanent error marks failed and continues', async () => {
    rpc.mockImplementation(offline)
    for (const n of [1, 2]) await sync.submit(addStock(n), stockOf)
    rpc.mockReset()
    rpc.mockImplementationOnce(() => Promise.resolve({ data: null, error: { code: 'P0002', message: 'medication not found' } })).mockImplementation(() => ok(1))
    await sync.flush()
    expect((await outbox()).map((i) => [i.op.opId, i.state, i.error])).toEqual([['op1', 'failed', 'medication not found']])
  })

  it('submit throws when its own op fails permanently online', async () => {
    rpc.mockImplementation(() => Promise.resolve({ data: null, error: { code: '22023', message: 'quantity must be greater than 0' } }))
    await expect(sync.submit(addStock(1), stockOf)).rejects.toMatchObject({ message: 'quantity must be greater than 0' })
    expect(await outbox()).toEqual([])
  })

  it.each([503, 502, 429])('a %i server error keeps the op queued instead of dropping it', async (code) => {
    rpc.mockImplementation(() => Promise.resolve({ data: null, error: { code: '', message: 'Unexpected token <' }, status: code }))
    expect(await sync.submit(addStock(1, 5), stockOf)).toBe(15)
    expect((await outbox()).map((i) => [i.op.opId, i.state])).toEqual([['op1', 'pending']])
    expect(sync.getStatus().online).toBe(true)
  })

  it('submit answers from the queue when the server is slow', async () => {
    rpc.mockImplementation(() => new Promise(() => {}))
    expect(await sync.submit(addStock(1, 5), stockOf, 50)).toBe(15)
    expect((await outbox()).map((i) => i.state)).toEqual(['pending'])
  })

  it('offline (navigator.onLine false) writes and reads skip the network', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    try {
      expect(await sync.submit(addStock(1, 5), stockOf)).toBe(15)
      expect(rpc).not.toHaveBeenCalled()
      const fetch = vi.fn(() => Promise.resolve([med(99)]))
      expect(stockOf({ meds: await sync.readThrough(fetch, (c) => c.meds, (c, v) => ({ ...c, meds: v })) })).toBe(15)
      expect(fetch).not.toHaveBeenCalled()
      expect(sync.getStatus().online).toBe(false)
    } finally {
      delete (navigator as unknown as { onLine?: boolean }).onLine
    }
  })

  it('null result is a permanent failure', async () => {
    rpc.mockImplementation(() => ok(null))
    const op: Op = { opId: 'd', at: new Date().toISOString(), kind: 'doseStatus', medId: 'm1', scheduledFor: '2026-10-20T12:00:00.000Z', status: 'taken' }
    await expect(sync.submit(op, () => null)).rejects.toMatchObject({ code: sync.STALE_DOSE_CODE })
  })

  it('401 sets needsSignIn and keeps op', async () => {
    rpc.mockImplementation(() => Promise.resolve({ data: null, error: { status: 401, code: 'PGRST301', message: 'JWT expired' } }))
    const seen: boolean[] = []
    sync.subscribe((s) => seen.push(s.needsSignIn))
    await sync.submit(addStock(1), stockOf)
    expect(seen.at(-1)).toBe(true)
    expect((await outbox()).map((i) => i.state)).toEqual(['pending'])
  })

  it('flush retries an op whose response was lost without double effect', async () => {
    let applied = 0
    rpc.mockImplementationOnce(() => (applied++, offline())).mockImplementation((_n: string, a: { p_op: string }) => (a.p_op === 'op1' ? ok(11) : ok(0)))
    await sync.submit(addStock(1), stockOf)
    await sync.flush()
    expect(applied).toBe(1)
    expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1])
    expect(await outbox()).toEqual([])
  })

  it('an op submitted during a running flush is sent by that flush', async () => {
    let release!: () => void
    rpc.mockImplementationOnce(() => new Promise((r) => (release = () => r({ data: 1, error: null })))).mockImplementation(() => ok(1))
    const first = sync.submit(addStock(1), stockOf)
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(1))
    const second = sync.submit(addStock(2), stockOf)
    await new Promise((r) => setTimeout(r, 20)) // second is queued while the first is in flight
    release()
    await Promise.all([first, second])
    expect(rpc.mock.calls.map((c) => c[1].p_op)).toEqual(['op1', 'op2'])
    expect(await outbox()).toEqual([])
  })

  it('concurrent flush calls run the queue once', async () => {
    rpc.mockImplementation(offline)
    await sync.submit(addStock(1), stockOf)
    rpc.mockReset()
    rpc.mockImplementation(() => ok(1))
    await Promise.all([sync.flush(), sync.flush(), sync.flush()])
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('readThrough serves cache while ops are pending', async () => {
    rpc.mockImplementation(offline)
    await sync.submit(addStock(1, 5), stockOf)
    const fetch = vi.fn(() => Promise.resolve([med(99)]))
    const meds = await sync.readThrough(fetch, (c) => c.meds, (c, v) => ({ ...c, meds: v }))
    expect(stockOf({ meds })).toBe(15)
    expect(fetch).not.toHaveBeenCalled()
    expect(sync.fromServer(meds)).toBe(false)
  })

  it('readThrough writes fresh data through when online', async () => {
    const meds = await sync.readThrough(() => Promise.resolve([med(42)]), (c) => c.meds, (c, v) => ({ ...c, meds: v }))
    expect(stockOf({ meds })).toBe(42)
    expect(sync.fromServer(meds)).toBe(true)
    const s = await store.openStore(user.id)
    expect(stockOf(await s.readCache())).toBe(42)
    s.close()
  })

  it('readThrough does not cache rows when the user changed during the fetch', async () => {
    const first = user.id
    const meds = await sync.readThrough(
      () => ((user.id = crypto.randomUUID()), Promise.resolve([med(42)])),
      (c) => c.meds,
      (c, v) => ({ ...c, meds: v }),
    )
    expect(stockOf({ meds })).toBe(42)
    const s = await store.openStore(first)
    expect(stockOf(await s.readCache())).toBe(10)
    s.close()
  })

  it('readThrough falls back to cache on a network error', async () => {
    const meds = await sync.readThrough(() => Promise.reject(new TypeError('Failed to fetch')), (c) => c.meds, (c, v) => ({ ...c, meds: v }))
    expect(stockOf({ meds })).toBe(10)
    expect(sync.fromServer(meds)).toBe(false)
  })

  it('readThrough rethrows a network error when nothing was ever cached', async () => {
    const s = await store.openStore(user.id)
    await s.clear()
    s.close()
    await expect(
      sync.readThrough(() => Promise.reject(new TypeError('Failed to fetch')), (c) => c.meds, (c, v) => ({ ...c, meds: v })),
    ).rejects.toThrow('Failed to fetch')
  })

  it('subscribe reports pending count changes', async () => {
    rpc.mockImplementation(offline)
    const seen: number[] = []
    sync.subscribe((s) => seen.push(s.pending))
    await sync.submit(addStock(1), stockOf)
    rpc.mockImplementation(() => ok(1))
    await sync.flush()
    expect(seen).toContain(1)
    expect(seen.at(-1)).toBe(0)
  })

  it('resetForSignOut deletes this user’s cache and outbox', async () => {
    rpc.mockImplementation(offline)
    await sync.submit(addStock(1), stockOf)
    expect(await sync.pendingCount()).toBe(1)
    await sync.resetForSignOut()
    expect(await outbox()).toEqual([])
  })

  it('a run stops sending when the signed-in user changes mid-flush', async () => {
    rpc.mockImplementation(offline)
    for (const n of [1, 2]) await sync.submit(addStock(n), stockOf)
    rpc.mockReset()
    rpc.mockImplementation(() => ((user.id = crypto.randomUUID()), ok(1)))
    await sync.flush()
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(select).not.toHaveBeenCalled()
  })

  it('resetForSignOut waits for a running flush', async () => {
    rpc.mockImplementation(offline)
    await sync.submit(addStock(1), stockOf)
    let release!: () => void
    rpc.mockReset()
    rpc.mockImplementation(() => new Promise((r) => (release = () => r({ data: 1, error: null }))))
    const flushing = sync.flush()
    await vi.waitFor(() => expect(rpc).toHaveBeenCalled())
    const reset = sync.resetForSignOut()
    release()
    await Promise.all([flushing, reset])
    expect(await outbox()).toEqual([])
  })

  it('resetForSignOut does not wait forever on a hung flush', async () => {
    rpc.mockImplementation(offline)
    await sync.submit(addStock(1), stockOf)
    rpc.mockReset()
    rpc.mockImplementation(() => new Promise(() => {})) // fetch never settles
    void sync.flush()
    await vi.waitFor(() => expect(rpc).toHaveBeenCalled())
    await Promise.race([sync.resetForSignOut(undefined, 50), new Promise((_, rej) => setTimeout(() => rej(new Error('hung')), 1000))])
    expect(await outbox()).toEqual([])
  })

  it('resetForSignOut works before anything opened the store', async () => {
    const s = await store.openStore(user.id)
    await s.enqueue(addStock(1))
    s.close()
    vi.resetModules()
    const fresh = await import('./sync')
    await fresh.resetForSignOut()
    expect(await outbox()).toEqual([])
  })

  it('reopens the store after another tab deleted it', async () => {
    rpc.mockImplementation(offline)
    await sync.submit(addStock(1), stockOf) // opens this tab's connection
    await store.deleteStore(user.id) // e.g. sign-out in another tab closes it
    const meds = await sync.readThrough(() => Promise.resolve([med(7)]), (c) => c.meds, (c, v) => ({ ...c, meds: v }))
    expect(stockOf({ meds })).toBe(7)
    expect(await sync.pendingCount()).toBe(0)
  })

  it('refresh after a write reads a fixed recent dose window', async () => {
    const s = await store.openStore(user.id)
    await s.writeCache({ ...(await s.readCache()), doses: [{ id: 'old', medication_id: 'm1', scheduled_for: '2020-01-01T00:00:00.000Z', status: 'taken' } as never] })
    s.close()
    rpc.mockImplementation(() => ok(11))
    await sync.submit(addStock(1), stockOf)
    const from = Date.parse(gte.mock.calls.at(-1)![1] as string)
    expect(Date.now() - from).toBeLessThanOrEqual(2 * 86_400_000 + 60_000)
  })

  it('forgetOtherUsers keeps only the signed-in user’s store', async () => {
    const other = await store.openStore('someone-else')
    await other.enqueue(addStock(9))
    other.close()
    await sync.forgetOtherUsers()
    const names = (await indexedDB.databases()).map((d) => d.name)
    expect(names).not.toContain('medtracker-offline-someone-else')
    expect(names).toContain(`medtracker-offline-${user.id}`)
  })

  // MT-200: loads and changes that overlap.
  const cached = async () => {
    const s = await store.openStore(user.id)
    const c = await s.readCache()
    s.close()
    return c
  }
  const at = new Date().toISOString()
  const dose = (status: string) => ({ id: 'd1', medication_id: 'm1', scheduled_for: at, status, snoozed_until: null }) as unknown as DoseEvent
  const take: Op = { opId: 'take', at, kind: 'doseStatus', medId: 'm1', scheduledFor: at, status: 'taken' }
  const seedDose = async () => {
    const s = await store.openStore(user.id)
    await s.writeCache({ ...(await s.readCache()), doses: [dose('pending')] })
    s.close()
    server.dose_events = [dose('pending')]
  }
  const loadDoses = (fetch: () => Promise<DoseEvent[]>) => sync.readThrough(fetch, (c) => c.doses, (c, doses) => ({ ...c, doses }))
  const gate = <T,>() => {
    let open!: (v: T) => void
    return { wait: new Promise<T>((r) => (open = r)), open }
  }

  it('meds, schedules and doses loaded together are all saved', async () => {
    const schedule = { id: 's1', medication_id: 'm1' } as Schedule
    await Promise.all([
      sync.readThrough(() => Promise.resolve([med(42)]), (c) => c.meds, (c, meds) => ({ ...c, meds })),
      sync.readThrough(() => Promise.resolve([schedule]), (c) => c.schedules, (c, schedules) => ({ ...c, schedules })),
      loadDoses(() => Promise.resolve([dose('pending')])),
    ])
    const c = await cached()
    expect([stockOf(c), c.schedules.length, c.doses.length]).toEqual([42, 1, 1])
  })

  it('two refills made together offline both count', async () => {
    rpc.mockImplementation(offline)
    await Promise.all([sync.submit(addStock(1, 5), stockOf), sync.submit(addStock(2, 7), stockOf)])
    expect(stockOf(await cached())).toBe(22)
    expect(await sync.pendingCount()).toBe(2)
  })

  it.each(['online', 'offline'])('a slow load never undoes a dose marked Taken meanwhile (%s)', async (net) => {
    await seedDose()
    rpc.mockImplementation(net === 'offline' ? offline : () => ((server.dose_events = [dose('taken')]), ok(dose('taken'))))
    const slow = gate<DoseEvent[]>()
    const fetch = vi.fn(() => Promise.resolve(server.dose_events as DoseEvent[])).mockImplementationOnce(() => slow.wait)
    const loading = loadDoses(fetch)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    await sync.submit(take, () => null)
    slow.open([dose('pending')])
    expect((await loading)[0].status).toBe('taken')
    expect((await cached()).doses[0].status).toBe('taken')
  })

  it('a change made while an earlier one is refreshing stays visible and is sent by the same run', async () => {
    await seedDose()
    const refreshing = gate<void>()
    rpc.mockImplementation((name: string) => {
      if (name === 'set_dose_status_at') server.dose_events = [dose('taken')]
      return ok(name === 'set_dose_status_at' ? dose('taken') : 1)
    })
    const before = server.dose_events
    select.mockImplementationOnce(() => refreshing.wait.then(() => ({ data: server.medications, error: null })))
    select.mockImplementationOnce(() => ok([])).mockImplementationOnce(() => ok(profile)).mockImplementationOnce(() => ok(before))
    const first = sync.submit(addStock(1), stockOf)
    await vi.waitFor(() => expect(select).toHaveBeenCalledTimes(4))
    const second = sync.submit(take, (c) => c.doses[0].status)
    await vi.waitFor(async () => expect((await outbox()).length).toBe(1))
    refreshing.open()
    expect(await second).toBe('taken')
    await first
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(['add_stock', 'set_dose_status_at'])
    expect(await outbox()).toEqual([])
    expect((await cached()).doses[0].status).toBe('taken')
  })

  it('a refresh keeps the effect of a change that is still waiting', async () => {
    rpc.mockImplementation(offline)
    for (const n of [1, 2]) await sync.submit(addStock(n, 5), stockOf)
    rpc.mockReset()
    server.medications = [med(15)] // the server has only the first refill
    rpc.mockImplementationOnce(() => ok(15)).mockImplementation(() => Promise.resolve({ data: null, error: { code: '', message: 'busy' }, status: 503 }))
    await sync.flush()
    expect(stockOf(await cached())).toBe(20)
    expect(await sync.pendingCount()).toBe(1)
  })

  it('a slow load started before a direct change (snooze) is read again', async () => {
    const slow = gate<DoseEvent[]>()
    const fetch = vi.fn(() => Promise.resolve([dose('missed')])).mockImplementationOnce(() => slow.wait)
    const loading = loadDoses(fetch)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    await sync.serverChanged()
    slow.open([dose('pending')])
    expect((await loading)[0].status).toBe('missed')
  })

  // MT-199: the server holds requests without answering.
  describe('a server that does not answer', () => {
    const meds = (fetch: () => Promise<Medication[]>) => sync.readThrough(fetch, (c) => c.meds, (c, v) => ({ ...c, meds: v }))
    const versions = () => {
      const seen: number[] = []
      sync.subscribe((s) => seen.push(s.dataVersion))
      return seen
    }

    it('gives the saved data after a second, then at once, and announces what a late answer changed', async () => {
      const answer = gate<Medication[]>()
      const seen = versions()
      const t0 = Date.now()
      expect(stockOf({ meds: await meds(() => answer.wait) })).toBe(10)
      const t1 = Date.now()
      expect(t1 - t0).toBeLessThan(1500)
      await meds(() => answer.wait)
      expect(Date.now() - t1).toBeLessThan(300)
      expect(seen.at(-1)).toBe(0)
      answer.open([med(42)])
      await vi.waitFor(() => expect(seen.at(-1)).toBeGreaterThan(0))
      expect(stockOf(await cached())).toBe(42)
    })

    it('a late answer that changes nothing announces nothing, so screens never reload in a loop', async () => {
      sync.markSlow()
      const seen = versions()
      const answer = gate<Medication[]>()
      await meds(() => answer.wait)
      answer.open([med(10)])
      await new Promise((r) => setTimeout(r, 50))
      expect(seen.at(-1)).toBe(0)
    })

    it('waits for the server when nothing is saved yet', async () => {
      const s = await store.openStore(user.id)
      await s.clear()
      s.close()
      sync.markSlow()
      expect(stockOf({ meds: await meds(() => new Promise((r) => setTimeout(() => r([med(42)]), 50))) })).toBe(42)
      expect(await sync.hasSavedData()).toBe(false)
    })

    it('wait holds out for the server, for reads whose answer is not kept', async () => {
      sync.markSlow()
      const late = () => new Promise<string>((r) => setTimeout(() => r('server'), 50))
      expect(await sync.readThrough(late, () => 'saved', (c) => c, { wait: true })).toBe('server')
    })

    it('says the data may be old when a late answer is an error, until a load works', async () => {
      sync.markSlow()
      await meds(() => new Promise((_, no) => setTimeout(() => no({ message: 'busy', code: '57014' }), 20)))
      await vi.waitFor(() => expect(sync.getStatus().outdated).toBe(true))
      expect(sync.getStatus().online).toBe(true)
      await meds(() => Promise.resolve([med(10)]))
      await vi.waitFor(() => expect(sync.getStatus().outdated).toBe(false))
    })

    it('a queued change that hangs does not hold up the screens', async () => {
      rpc.mockImplementation(() => new Promise(() => {}))
      await sync.submit(addStock(1, 5), stockOf, 20)
      expect(stockOf({ meds: await meds(() => Promise.resolve([med(99)])) })).toBe(15)
    })
  })

  it('deleteMed op goes through a table delete', async () => {
    del.mockImplementation(() => Promise.resolve({ error: null }))
    await sync.submit({ opId: 'x', at: new Date().toISOString(), kind: 'deleteMed', medId: 'm1' }, () => undefined)
    expect(del).toHaveBeenCalledWith('m1')
  })
})
