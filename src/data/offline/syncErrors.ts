// Sorting server/network errors into what the sync should do about them.
export const STALE_DOSE_CODE = 'STALE_DOSE'
export type ErrorLike = { name?: string; message?: string; code?: string; status?: number }

export function classify(e: unknown): 'network' | 'retry' | 'auth' | 'permanent' {
  const err = (e ?? {}) as ErrorLike
  const msg = err.message ?? ''
  // Server overloaded or down (5xx, 429): try again later, never drop the change.
  if (err.status === 429 || (err.status ?? 0) >= 500) return 'retry'
  if (err.status === 401 || err.code === 'PGRST301' || /jwt|refresh token/i.test(msg)) return 'auth'
  if (err.name === 'TypeError' || e instanceof TypeError || /fetch|network/i.test(msg)) return 'network'
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'network'
  return 'permanent'
}
