import { AuthRetryableFetchError, AuthApiError } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const getSession = vi.hoisted(() => vi.fn())
vi.mock('@supabase/supabase-js', async (orig) => ({
  ...(await orig<typeof import('@supabase/supabase-js')>()),
  createClient: () => ({ auth: { getSession, storageKey: 'sb-test-auth-token' } }),
}))
const mem = vi.hoisted(() => new Map<string, string>())
vi.hoisted(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) },
  })
})
import { currentUserId, serverFetch, sessionUser } from './supabase'

const stored = { access_token: 'a', refresh_token: 'r', expires_at: 1, user: { id: 'u1', is_anonymous: false } }

beforeEach(() => {
  mem.clear()
  getSession.mockReset()
})

describe('sessionUser', () => {
  it('returns the live session user', async () => {
    getSession.mockResolvedValue({ data: { session: { user: { id: 'u2' } } }, error: null })
    expect((await sessionUser())?.id).toBe('u2')
  })

  it('offline with an expired token keeps the stored user', async () => {
    mem.set('sb-test-auth-token', JSON.stringify(stored))
    getSession.mockResolvedValue({ data: { session: null }, error: new AuthRetryableFetchError('Failed to fetch', 0) })
    expect((await sessionUser())?.id).toBe('u1')
    expect(await currentUserId()).toBe('u1')
  })

  it('a rejected refresh (not a network error) means signed out', async () => {
    mem.set('sb-test-auth-token', JSON.stringify(stored))
    getSession.mockResolvedValue({ data: { session: null }, error: new AuthApiError('Invalid Refresh Token', 400, 'refresh_token_not_found') })
    expect(await sessionUser()).toBeNull()
  })

  it('a refresh stuck retrying offline does not block: the stored user answers', async () => {
    vi.useFakeTimers()
    try {
      mem.set('sb-test-auth-token', JSON.stringify(stored))
      let settle!: (v: unknown) => void
      getSession.mockReturnValue(new Promise((r) => (settle = r))) // supabase-js backs off for ~25 s offline
      const user = sessionUser()
      await vi.advanceTimersByTimeAsync(1000)
      expect((await user)?.id).toBe('u1')
      settle({ data: { session: null }, error: null })
    } finally {
      vi.useRealTimers()
    }
  })

  it('only the first check waits on a stuck refresh (MT-199)', async () => {
    vi.useFakeTimers()
    try {
      mem.set('sb-test-auth-token', JSON.stringify(stored))
      let settle!: (v: unknown) => void
      getSession.mockReturnValue(new Promise((r) => (settle = r)))
      const first = sessionUser()
      await vi.advanceTimersByTimeAsync(1000)
      expect((await first)?.id).toBe('u1')
      expect((await sessionUser())?.id).toBe('u1') // no timer advanced
      settle({ data: { session: { user: { id: 'u1' } } }, error: null })
      await vi.advanceTimersByTimeAsync(0)
      getSession.mockResolvedValue({ data: { session: { user: { id: 'u2' } } }, error: null })
      expect((await sessionUser())?.id).toBe('u2')
    } finally {
      vi.useRealTimers()
    }
  })

  it('signed out (nothing stored) stays signed out', async () => {
    getSession.mockResolvedValue({ data: { session: null }, error: new AuthRetryableFetchError('Failed to fetch', 0) })
    expect(await sessionUser()).toBeNull()
    await expect(currentUserId()).rejects.toThrow('Not signed in')
  })
})

describe('serverFetch', () => {
  const url = 'https://x.example/rest/v1/medications'
  const as = (token: unknown) => ({ headers: { Authorization: `Bearer ${token}` } })

  it('gives up after 20 s without an answer', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', (_u: string, init: RequestInit) => new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason))))
    try {
      const failed = serverFetch(url, as('t')).catch((e: unknown) => e)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await failed).toMatchObject({ name: 'AbortError' })
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it('never asks for data as nobody while a user is signed in', async () => {
    const net = vi.fn(() => Promise.resolve(new Response('[]')))
    vi.stubGlobal('fetch', net)
    const anon = as(import.meta.env.VITE_SUPABASE_ANON_KEY)
    try {
      mem.set('sb-test-auth-token', JSON.stringify(stored))
      await expect(serverFetch(url, anon)).rejects.toThrow('Failed to fetch')
      expect(net).not.toHaveBeenCalled()
      await serverFetch(url, as('user-token'))
      mem.clear()
      await serverFetch(url, anon)
      expect(net).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
