import { describe, expect, it } from 'vitest'
import { signActionToken, signActToken, signCheckToken, verifyActionToken, verifyActToken, verifyCheckToken } from './actionToken'

const key = 'k'.repeat(32)
const claims = { doseId: 'd-1', userId: 'u-1', exp: Date.now() + 60_000 }

describe('action token', () => {
  it('round-trips claims', async () => {
    const t = await signActionToken(claims, key)
    expect(await verifyActionToken(t, key)).toEqual(claims)
  })
  it('rejects tampered payload', async () => {
    const t = await signActionToken(claims, key)
    const [, sig] = t.split('.')
    const forged = btoa(JSON.stringify({ ...claims, doseId: 'd-2' }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    expect(await verifyActionToken(`${forged}.${sig}`, key)).toBeNull()
  })
  it('rejects wrong key', async () => {
    const t = await signActionToken(claims, key)
    expect(await verifyActionToken(t, 'z'.repeat(32))).toBeNull()
  })
  it('rejects expired (now > exp)', async () => {
    const t = await signActionToken(claims, key)
    expect(await verifyActionToken(t, key, claims.exp + 1)).toBeNull()
  })
  it('rejects malformed input', async () => {
    expect(await verifyActionToken('garbage', key)).toBeNull()
    expect(await verifyActionToken('a.b.c', key)).toBeNull()
    expect(await verifyActionToken('', key)).toBeNull()
  })
})

describe('check token', () => {
  const check = { kind: 'check' as const, userId: 'u-1', exp: Date.now() + 60_000 }

  it('round-trips claims', async () => {
    expect(await verifyCheckToken(await signCheckToken(check, key), key)).toEqual(check)
  })
  it('rejects wrong key and expired', async () => {
    const t = await signCheckToken(check, key)
    expect(await verifyCheckToken(t, 'z'.repeat(32))).toBeNull()
    expect(await verifyCheckToken(t, key, check.exp + 1)).toBeNull()
  })
  it('is never accepted as an action token, nor an action token as a check token', async () => {
    expect(await verifyActionToken(await signCheckToken(check, key), key)).toBeNull()
    expect(await verifyCheckToken(await signActionToken(claims, key), key)).toBeNull()
  })
})

describe('act token (MT-176)', () => {
  const act = { kind: 'act' as const, userId: 'u-1', exp: Date.now() + 60_000 }

  it('round-trips claims, and rejects wrong key and expired', async () => {
    const t = await signActToken(act, key)
    expect(await verifyActToken(t, key)).toEqual(act)
    expect(await verifyActToken(t, 'z'.repeat(32))).toBeNull()
    expect(await verifyActToken(t, key, act.exp + 1)).toBeNull()
  })
  it('each kind is rejected by the other kinds\' checks', async () => {
    const [a, c, d] = [await signActToken(act, key), await signCheckToken({ ...act, kind: 'check' }, key), await signActionToken(claims, key)]
    expect(await verifyActToken(c, key)).toBeNull()
    expect(await verifyActToken(d, key)).toBeNull()
    expect(await verifyCheckToken(a, key)).toBeNull()
    expect(await verifyActionToken(a, key)).toBeNull()
  })
})
