// Sorting server/network errors into what the sync should do about them.
export const STALE_DOSE_CODE = 'STALE_DOSE'
export type ErrorLike = { name?: string; message?: string; code?: string; status?: number }

// What browsers say when a request got no answer. Safari: "Load failed", "The network connection was
// lost", "The Internet connection appears to be offline". supabase-js puts the error's name in front
// ("TypeError: Load failed"), which no server message has, so an unknown wording is caught too.
const NO_ANSWER = /^\w*Error: |fetch|network|load failed|internet connection|request to the edge function/i

/** True when the request never got an answer (no connection), as opposed to a refusal by the server. */
export function isNetworkError(e: unknown): boolean {
  const err = (e ?? {}) as ErrorLike
  if (err.status === 0) return true
  // An HTTP error status or a database error code: the server did answer.
  if ((err.status ?? 0) >= 400 || (typeof err.code === 'string' && err.code)) return false
  return NO_ANSWER.test(err.message ?? '')
}

export function classify(e: unknown): 'network' | 'retry' | 'auth' | 'permanent' {
  const err = (e ?? {}) as ErrorLike
  const msg = err.message ?? ''
  // Server overloaded or down (5xx, 429): try again later, never drop the change.
  if (err.status === 429 || (err.status ?? 0) >= 500) return 'retry'
  if (err.status === 401 || err.code === 'PGRST301' || /jwt|refresh token/i.test(msg)) return 'auth'
  if (isNetworkError(e) || err.name === 'TypeError' || e instanceof TypeError) return 'network'
  if (err.status || err.code) return 'permanent' // the server answered, so being offline now changes nothing
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'network'
  return 'permanent'
}
