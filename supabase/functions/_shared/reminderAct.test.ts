import { describe, expect, it, vi } from 'vitest'
import { signActionToken, signActToken, signCheckToken } from './actionToken'
import { reminderAct, type ActDeps } from './reminderAct'

const key = 'k'.repeat(32)
const now = Date.parse('2026-11-03T15:00:00Z')
const MED = '3f2b8c1e-0000-4000-8000-000000000001'
const DUE = '2026-11-03T14:55:00.000Z'
const tokenFor = (userId = 'u-1') => signActToken({ kind: 'act', userId, exp: now + 60_000 }, key)
const body = async (over: Record<string, unknown> = {}) => ({
  token: await tokenFor(), medId: MED, scheduledFor: DUE, action: 'taken', actedAt: now - 30_000, snoozeMinutes: 10, ...over,
})
const deps = (over: Partial<ActDeps> = {}) => {
  const d = {
    key,
    now,
    findDose: vi.fn(async () => ({ id: 'd-1' })),
    markTaken: vi.fn(async () => true),
    snooze: vi.fn(async () => true),
    ...over,
  }
  return d
}

describe('reminderAct (MT-176)', () => {
  it('Taken: marks the dose with the time of the tap and replies taken', async () => {
    const d = deps()
    expect(await reminderAct(await body(), d)).toEqual({ status: 200, body: { status: 'taken' } })
    expect(d.findDose).toHaveBeenCalledWith(MED, 'u-1', DUE)
    expect(d.markTaken).toHaveBeenCalledWith('d-1', new Date(now - 30_000).toISOString())
  })
  it('Taken twice is still 200 (the database leaves a taken dose and its stock as they are)', async () => {
    const d = deps()
    for (let i = 0; i < 2; i++) expect((await reminderAct(await body(), d)).status).toBe(200)
  })
  it('rejects a bad token, and tokens of the other kinds', async () => {
    const d = deps()
    const others = [
      'garbage',
      await signCheckToken({ kind: 'check', userId: 'u-1', exp: now + 60_000 }, key),
      await signActionToken({ doseId: 'd-1', userId: 'u-1', exp: now + 60_000 }, key),
      await signActToken({ kind: 'act', userId: 'u-1', exp: now - 1 }, key),
    ]
    for (const token of others) expect((await reminderAct(await body({ token }), d)).status).toBe(401)
    expect(d.findDose).not.toHaveBeenCalled()
  })
  it('looks the dose up for the token\'s user only: another user\'s dose is 404 and nothing is written', async () => {
    const d = deps({ findDose: vi.fn(async (_m, userId) => (userId === 'u-2' ? { id: 'd-1' } : null)) })
    expect((await reminderAct(await body(), d)).status).toBe(404)
    expect(d.markTaken).not.toHaveBeenCalled()
    expect(d.snooze).not.toHaveBeenCalled()
  })
  it('no dose row is 404 and no row is created', async () => {
    const d = deps({ findDose: vi.fn(async () => null) })
    expect((await reminderAct(await body({ action: 'snooze' }), d)).status).toBe(404)
  })
  it('accepts doses from 48 hours back up to 5 minutes ahead, judged by the server clock', async () => {
    const d = deps()
    const at = (ms: number) => new Date(now + ms).toISOString()
    for (const ms of [-48 * 3_600_000, 5 * 60_000]) expect((await reminderAct(await body({ scheduledFor: at(ms) }), d)).status).toBe(200)
    for (const ms of [-48 * 3_600_000 - 1, 5 * 60_000 + 1]) expect((await reminderAct(await body({ scheduledFor: at(ms) }), d)).status).toBe(400)
  })
  it('rejects malformed requests', async () => {
    const d = deps()
    for (const over of [{ medId: 'x' }, { scheduledFor: 'nope' }, { action: 'skip' }, { actedAt: 'now' }, { snoozeMinutes: 7 }]) {
      expect((await reminderAct(await body(over), d)).status).toBe(400)
    }
    expect((await reminderAct(null, d)).status).toBe(400)
    expect(d.findDose).not.toHaveBeenCalled()
  })
  it('Snooze ends at a fixed time: the tap plus the snooze length, so sending it again changes nothing', async () => {
    const d = deps()
    const b = await body({ action: 'snooze', snoozeMinutes: 15 })
    for (let i = 0; i < 2; i++) expect(await reminderAct(b, d)).toEqual({ status: 200, body: { status: 'snooze' } })
    expect(d.snooze).toHaveBeenNthCalledWith(1, 'd-1', 'u-1', new Date(now - 30_000 + 15 * 60_000).toISOString())
    expect(d.snooze).toHaveBeenNthCalledWith(2, 'd-1', 'u-1', new Date(now - 30_000 + 15 * 60_000).toISOString())
  })
  it('Snooze clamps the tap time like the database: not in the future, not older than 7 days', async () => {
    const d = deps()
    await reminderAct(await body({ action: 'snooze', actedAt: now + 3_600_000 }), d)
    expect(d.snooze).toHaveBeenLastCalledWith('d-1', 'u-1', new Date(now + 10 * 60_000).toISOString())
    await reminderAct(await body({ action: 'snooze', actedAt: 0 }), d)
    expect(d.snooze).toHaveBeenLastCalledWith('d-1', 'u-1', new Date(now - 7 * 86_400_000 + 10 * 60_000).toISOString())
  })
  it('Snooze on a dose that is no longer pending is a final 409', async () => {
    const d = deps({ snooze: vi.fn(async () => false) })
    expect((await reminderAct(await body({ action: 'snooze' }), d)).status).toBe(409)
  })
  it('a failing lookup or write is 500', async () => {
    const boom = vi.fn(async () => {
      throw new Error('db down')
    })
    expect((await reminderAct(await body(), deps({ findDose: boom }))).status).toBe(500)
    expect((await reminderAct(await body(), deps({ markTaken: boom }))).status).toBe(500)
  })
})
