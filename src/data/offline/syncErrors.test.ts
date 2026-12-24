import { describe, expect, it } from 'vitest'
import { classify, isNetworkError } from './syncErrors'

describe('classify', () => {
  // MT-196: a save the server refuses for over-long text must fail with its message, never retry forever.
  it('treats a text-limit rejection from save_med as permanent', () =>
    expect(classify({ code: '22023', status: 400, message: 'Name must be 100 characters or fewer' })).toBe('permanent'))

  // MT-198: supabase-js reports a failed request as "<name>: <browser's wording>", status 0, empty code.
  it.each([
    'TypeError: Load failed', // Safari
    'TypeError: The network connection was lost.', // Safari
    'TypeError: The Internet connection appears to be offline.', // Safari
    'TypeError: cancelled', // Safari
    'TypeError: Failed to fetch', // Chrome
    'TypeError: NetworkError when attempting to fetch resource.', // Firefox
    'AbortError: signal is aborted without reason',
  ])('a request that failed with "%s" is a lost connection', (message) => {
    expect(classify({ message, code: '', status: 0 })).toBe('network')
    expect(classify({ message, code: '' })).toBe('network') // reads carry no status
  })

  it('any request without an HTTP answer is a lost connection, whatever it says', () =>
    expect(classify(Object.assign(new Error('La connexion a échoué'), { status: 0 }))).toBe('network'))

  it.each([
    { code: 'P0002', message: 'medication not found' },
    { code: '22023', message: 'network name is too long' },
    { code: '', status: 400, message: 'could not fetch that row' },
    { code: '42501', status: 403, message: 'permission denied' },
  ])('a refusal by the server stays permanent: $message', (e) => {
    expect(classify(e)).toBe('permanent')
    expect(isNetworkError(e)).toBe(false)
  })
})
