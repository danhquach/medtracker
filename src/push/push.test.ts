import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ del: vi.fn(), rpc: vi.fn(), row: vi.fn(), update: vi.fn(), user: 'u1' as string | null }))
vi.mock('../lib/supabase', () => ({
  supabase: {
    from: () => ({
      delete: () => ({ eq: db.del }),
      select: () => ({ eq: () => ({ maybeSingle: db.row }) }),
      update: () => ({ eq: db.update }),
    }),
    auth: { getSession: async () => ({ data: { session: db.user ? { user: { id: db.user } } : null } }) },
    rpc: db.rpc,
  },
}))

import { closeDoseNotification } from './closeStale'
import { enablePushOnThisDevice, getDeviceState, removeThisDeviceSubscription, setDeviceEnabled } from './subscribe'

const note = (tag: string) => ({ tag, close: vi.fn() })

function stubBrowser(reg: object | undefined) {
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: () => Promise.resolve(reg), ready: Promise.resolve(reg) }, userAgent: '' })
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: () => Promise.resolve('granted') })
}

beforeEach(() => {
  db.del.mockReset()
  db.del.mockResolvedValue({ error: null })
  db.rpc.mockReset()
  db.rpc.mockResolvedValue({ error: null })
  db.row.mockReset()
  db.row.mockResolvedValue({ data: { enabled: true }, error: null })
  db.update.mockReset()
  db.update.mockResolvedValue({ error: null })
  db.user = 'u1'
  localStorage.clear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('closeDoseNotification', () => {
  it('closes notifications with the dose tag', async () => {
    const n = note('d1')
    const getNotifications = vi.fn(async () => [n])
    stubBrowser({ getNotifications })
    await closeDoseNotification('d1')
    expect(getNotifications).toHaveBeenCalledWith({ tag: 'd1' })
    expect(n.close).toHaveBeenCalled()
  })
  it('no registration: no throw', async () => {
    stubBrowser(undefined)
    await expect(closeDoseNotification('d1')).resolves.toBeUndefined()
  })
})

describe('removeThisDeviceSubscription', () => {
  const mkReg = (unsubscribe = vi.fn(async () => true)) => {
    const n = note('d1')
    return { unsubscribe, n, reg: { pushManager: { getSubscription: async () => ({ endpoint: 'https://e', unsubscribe }) }, getNotifications: async () => [n] } }
  }

  it('deletes the row, unsubscribes, closes all notifications', async () => {
    const { reg, unsubscribe, n } = mkReg()
    stubBrowser(reg)
    await removeThisDeviceSubscription()
    expect(db.del).toHaveBeenCalledWith('endpoint', 'https://e')
    expect(unsubscribe).toHaveBeenCalled()
    expect(n.close).toHaveBeenCalled()
  })

  it('unsubscribes even when the delete returns an error or throws', async () => {
    for (const mock of [() => Promise.resolve({ error: { message: 'rls' } }), () => Promise.reject(new Error('net'))]) {
      db.del.mockImplementation(mock)
      const { reg, unsubscribe } = mkReg()
      stubBrowser(reg)
      await removeThisDeviceSubscription()
      expect(unsubscribe).toHaveBeenCalled()
    }
  })

  it('resolves when the browser hangs', async () => {
    vi.useFakeTimers()
    stubBrowser({ pushManager: { getSubscription: () => new Promise(() => {}) }, getNotifications: async () => [] })
    const p = removeThisDeviceSubscription(3000)
    await vi.advanceTimersByTimeAsync(3100)
    await expect(p).resolves.toBeUndefined()
  })
})

describe('enablePushOnThisDevice', () => {
  it('throws instead of sending empty keys', async () => {
    const sub = { endpoint: 'https://e', toJSON: () => ({ keys: {} }) }
    stubBrowser({ pushManager: { getSubscription: async () => sub } })
    await expect(enablePushOnThisDevice('x')).rejects.toThrow(/keys/)
    expect(db.rpc).not.toHaveBeenCalled()
  })
})

describe('reconnecting lost reminders', () => {
  /** A browser whose subscription can be dropped; subscribing makes a new endpoint each time. */
  function browser() {
    let n = 0
    type Sub = { endpoint: string; unsubscribe: () => Promise<boolean>; toJSON: () => object }
    const b = { sub: null as Sub | null, subscribe: vi.fn(), drop: () => void (b.sub = null) }
    b.subscribe.mockImplementation(async () => {
      const endpoint = `https://e${++n}`
      return (b.sub = {
        endpoint,
        unsubscribe: async () => ((b.sub = null), true),
        toJSON: () => ({ keys: { p256dh: 'p', auth: 'a' } }),
      })
    })
    stubBrowser({ pushManager: { getSubscription: async () => b.sub, subscribe: b.subscribe }, getNotifications: async () => [] })
    return b
  }
  const claimed = () => db.rpc.mock.calls.map((c) => (c[1] as { p_endpoint: string }).p_endpoint)
  beforeEach(() => vi.stubEnv('VITE_VAPID_PUBLIC_KEY', 'AAAA'))
  afterEach(() => vi.unstubAllEnvs())

  it('subscribes again when the browser dropped the subscription', async () => {
    const b = browser()
    await enablePushOnThisDevice('x')
    b.drop()
    expect(await getDeviceState()).toBe('on')
    expect(claimed()).toEqual(['https://e1', 'https://e2'])
  })

  it('replaces a subscription the server pruned', async () => {
    browser()
    await enablePushOnThisDevice('x')
    db.row.mockResolvedValue({ data: null, error: null })
    expect(await getDeviceState()).toBe('on')
    expect(claimed()).toEqual(['https://e1', 'https://e2'])
  })

  it('remembers a device that was turned on before this existed', async () => {
    const b = browser()
    await b.subscribe()
    expect(await getDeviceState()).toBe('on')
    b.drop()
    expect(await getDeviceState()).toBe('on')
    expect(claimed()).toEqual(['https://e2'])
  })

  it('stays off when never turned on, turned off, signed out, or another user is signed in', async () => {
    const b = browser()
    expect(await getDeviceState()).toBe('off')

    await enablePushOnThisDevice('x')
    await setDeviceEnabled(false)
    b.drop()
    expect(await getDeviceState()).toBe('off')

    await enablePushOnThisDevice('x')
    await removeThisDeviceSubscription()
    expect(await getDeviceState()).toBe('off')

    await enablePushOnThisDevice('x')
    b.drop()
    db.user = 'u2'
    expect(await getDeviceState()).toBe('off')
    expect(db.rpc).toHaveBeenCalledTimes(3)
  })

  it('keeps the subscription when the server cannot be asked', async () => {
    const b = browser()
    await enablePushOnThisDevice('x')
    db.row.mockResolvedValue({ data: null, error: { message: 'offline' } })
    expect(await getDeviceState()).toBe('off')
    expect(b.sub?.endpoint).toBe('https://e1')
    expect(db.rpc).toHaveBeenCalledTimes(1)
  })

  it('shows off when reconnecting fails, and tries again next time', async () => {
    const b = browser()
    await enablePushOnThisDevice('x')
    b.drop()
    b.subscribe.mockRejectedValueOnce(new Error('NotAllowedError'))
    expect(await getDeviceState()).toBe('off')
    expect(await getDeviceState()).toBe('on')
  })

  it('reconnects once when asked twice at the same time', async () => {
    const b = browser()
    await enablePushOnThisDevice('x')
    b.drop()
    expect(await Promise.all([getDeviceState(), getDeviceState()])).toEqual(['on', 'on'])
    expect(b.subscribe).toHaveBeenCalledTimes(2)
  })

  it('signing out while the server is being asked still turns reconnecting off', async () => {
    browser()
    await enablePushOnThisDevice('x')
    let answer!: (reply: object) => void
    db.row.mockReturnValueOnce(new Promise<object>((r) => (answer = r)))
    const state = getDeviceState()
    await vi.waitFor(() => expect(db.row).toHaveBeenCalled())
    await removeThisDeviceSubscription()
    answer({ data: { enabled: true }, error: null })
    await state
    expect(await getDeviceState()).toBe('off')
    expect(db.rpc).toHaveBeenCalledTimes(1)
  })

  it('signing out mid-reconnect leaves no subscription behind', async () => {
    const b = browser()
    await enablePushOnThisDevice('x')
    b.drop()
    const state = getDeviceState()
    await vi.waitFor(() => expect(b.subscribe).toHaveBeenCalledTimes(2))
    await removeThisDeviceSubscription()
    await state
    expect(b.sub).toBeNull()
    expect(await getDeviceState()).toBe('off')
  })
})
