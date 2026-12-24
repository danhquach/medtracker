import { createClient, isAuthRetryableFetchError, type User } from '@supabase/supabase-js'

/**
 * The address the app opened at, read before supabase-js reads an email link's result from it and
 * clears it (see EmailLinkNotice).
 */
export const landingUrl = typeof location === 'undefined' ? '' : location.href

const REQUEST_TIMEOUT_MS = 20_000

/**
 * fetch for every server call. One that gets no answer in 20 s (the body included) is given up, which
 * counts as a lost connection. So does a data request sent as nobody because the signed-in user's
 * token couldn't be refreshed: row security would answer it with empty lists, not an error.
 */
export const serverFetch: typeof fetch = async (input, init) => {
  if (new Headers(init?.headers).get('Authorization') === `Bearer ${ANON_KEY}` && String(input).includes('/rest/v1/') && storedUser())
    throw new TypeError('Failed to fetch: the session could not be refreshed')
  const giveUp = new AbortController()
  setTimeout(() => giveUp.abort(), REQUEST_TIMEOUT_MS)
  init?.signal?.addEventListener('abort', () => giveUp.abort(), { once: true })
  if (init?.signal?.aborted) giveUp.abort()
  return fetch(input, { ...init, signal: giveUp.signal })
}

const ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string
export const supabase = createClient(import.meta.env.VITE_SUPABASE_URL as string, ANON_KEY, { global: { fetch: serverFetch } })

function storedUser(): User | null {
  try {
    const key = (supabase.auth as unknown as { storageKey: string }).storageKey
    const raw = localStorage.getItem(key)
    return raw ? ((JSON.parse(raw) as { user?: User }).user ?? null) : null
  } catch {
    return null
  }
}

let stuck = false // the last session check is still waiting on a token refresh

/**
 * The signed-in user. Offline with an expired access token, supabase-js retries the refresh for
 * ~25 s and then reports no session although it is still stored; keep that user (without waiting
 * more than 1 s, and only once while it hangs) so the app works offline: requests fail as network errors and queued changes
 * wait. A real sign-out or a rejected refresh token clears the stored session.
 */
export async function sessionUser(): Promise<User | null> {
  if (stuck) {
    const user = storedUser()
    if (user) return user
  }
  const slow = Symbol('slow')
  let timer: ReturnType<typeof setTimeout> | undefined
  const session = supabase.auth.getSession()
  const r = await Promise.race([
    session,
    new Promise<typeof slow>((resolve) => (timer = setTimeout(() => resolve(slow), 1000))),
  ])
  clearTimeout(timer)
  if (r === slow) {
    stuck = true
    const settled = () => void (stuck = false)
    session.then(settled, settled)
    return storedUser()
  }
  if (r.data.session) return r.data.session.user
  return isAuthRetryableFetchError(r.error) ? storedUser() : null
}

export async function currentUserId(): Promise<string> {
  const id = (await sessionUser())?.id
  if (!id) throw new Error('Not signed in')
  return id
}
