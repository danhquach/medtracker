import { describe, expect, it } from 'vitest'
import { classify } from './syncErrors'

describe('classify', () => {
  // MT-196: a save the server refuses for over-long text must fail with its message, never retry forever.
  it('treats a text-limit rejection from save_med as permanent', () =>
    expect(classify({ code: '22023', status: 400, message: 'Name must be 100 characters or fewer' })).toBe('permanent'))
})
