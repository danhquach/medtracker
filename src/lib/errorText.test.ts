import { describe, expect, it } from 'vitest'
import { errorText, NO_CONNECTION } from './errorText'

describe('errorText', () => {
  it('never shows the browser\'s wording for a failed request', () => {
    expect(errorText(new TypeError('Load failed'), 'x')).toBe(NO_CONNECTION)
    expect(errorText({ message: 'TypeError: Load failed', code: '', details: '', hint: '' }, 'x')).toBe(NO_CONNECTION)
    expect(errorText(Object.assign(new Error('Load failed'), { name: 'AuthRetryableFetchError', status: 0 }), 'x')).toBe(NO_CONNECTION)
    expect(errorText(Object.assign(new Error('Failed to send a request to the Edge Function'), { name: 'FunctionsFetchError' }), 'x')).toBe(NO_CONNECTION)
  })

  it('keeps the message of any other error, and the fallback for a non-error', () => {
    expect(errorText(new Error('medication not found'), 'x')).toBe('medication not found')
    expect(errorText({ code: 'P0002', message: 'raw row' }, 'Could not save')).toBe('Could not save')
  })
})
