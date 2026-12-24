import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DoseEvent, Medication, Profile, Schedule } from '../lib/types'

const h = vi.hoisted(() => {
  const pending: { id: number }[] = []
  const listeners: Record<string, (a: unknown) => void> = {}
  const taps: unknown[] = []
  const ln = {
    checkPermissions: vi.fn(async () => ({ display: 'granted' })),
    requestPermissions: vi.fn(async () => ({ display: 'granted' })),
    getPending: vi.fn(async () => ({ notifications: [...pending] })),
    schedule: vi.fn(async ({ notifications }: { notifications: { id: number; schedule?: { at: Date } }[] }) => {
      for (const n of notifications) if (!pending.some((p) => p.id === n.id)) pending.push({ id: n.id })
      return { notifications }
    }),
    cancel: vi.fn(async ({ notifications }: { notifications: { id: number }[] }) => {
      for (const n of notifications) pending.splice(pending.findIndex((p) => p.id === n.id), 1)
    }),
    getDeliveredNotifications: vi.fn(async () => ({ notifications: [] })),
    removeDeliveredNotifications: vi.fn(async () => {}),
    removeAllDeliveredNotifications: vi.fn(async () => {}),
    createChannel: vi.fn(async () => {}),
    registerActionTypes: vi.fn(async () => {}),
    addListener: vi.fn(async (event: string, fn: (a: unknown) => void) => {
      listeners[event] = fn
      return { remove: async () => {} }
    }),
    reminderActions: vi.fn(async () => ({ actions: [...taps] })),
    forgetReminderActions: vi.fn(async ({ upTo }: { upTo: number }) => {
      taps.splice(0, taps.length, ...taps.filter((t) => (t as { actedAt: number }).actedAt > upTo))
    }),
  }
  const invoke = vi.fn()
  return { ln, pending, taps, listeners, invoke, act: (a: unknown) => listeners.localNotificationActionPerformed?.(a) }
})

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true } }))
vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: h.ln }))
vi.mock('../data/meds', () => ({ listMeds: vi.fn(), listSchedules: vi.fn() }))
vi.mock('../data/profile', () => ({ getProfile: vi.fn() }))
// fresh: the doses read came from the server; false: the cache answered (offline, or a flush pending).
const net = vi.hoisted(() => ({ fresh: true }))
vi.mock('../data/offline/sync', () => ({ subscribe: vi.fn(), fromServer: (v: object) => net.fresh || 'fresh' in v }))
vi.mock('../data/doses', () => ({ listDoses: vi.fn(), setDoseStatus: vi.fn(), snoozeDose: vi.fn(), SNOOZE_MINUTES: [5, 10, 15, 30, 60] }))
vi.mock('../lib/supabase', () => ({ supabase: { functions: { invoke: h.invoke } } }))

const meds = await import('../data/meds')
const profile = await import('../data/profile')
const doses = await import('../data/doses')
const r = await import('./reminders')
const { reminderId } = await import('./plan')

const NOW = Date.parse('2026-10-20T14:00:00Z') // Tue 10:00 Toronto
const med: Medication = {
  id: 'm1', user_id: 'u1', name: 'A', strength: null, form: null, notes: null, units_per_dose: 1, stock: null,
  refill_threshold_days: 7, notify: true, paused: false, refill_alerted_at: null, created_at: '', updated_at: '',
}
const sched: Schedule = {
  id: 's1', user_id: 'u1', medication_id: 'm1', kind: 'daily', times: ['20:00:00'], weekdays: null, interval_days: null,
  start_date: null, end_date: null,
}
const prof = { time_zone: 'America/Toronto', snooze_minutes: 5 } as Profile
const DUE = '2026-10-21T00:00:00.000Z' // tonight 20:00
const row = (over: Partial<DoseEvent> = {}): DoseEvent => ({
  id: 'd1', user_id: 'u1', medication_id: 'm1', scheduled_for: DUE, status: 'pending', acted_at: null, notified_at: null,
  snoozed_until: null, ...over,
})
/** Taps a notification button, then waits for the queued save and sync to finish. */
const tap = async (actionId: string, repeat = 0) => {
  h.act({ actionId, notification: { id: reminderId('m1', DUE, repeat), title: '', body: '', extra: { medId: 'm1', scheduledFor: DUE } } })
  await r.syncReminders()
}
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 50 && !cond(); i++) await new Promise((res) => setTimeout(res, 0))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  localStorage.clear()
  h.pending.length = 0
  h.taps.length = 0
  localStorage.setItem('medtracker-reminders-on', 'true')
  vi.mocked(meds.listMeds).mockResolvedValue([med])
  vi.mocked(meds.listSchedules).mockResolvedValue([sched])
  vi.mocked(profile.getProfile).mockResolvedValue(prof)
  vi.mocked(doses.listDoses).mockResolvedValue([])
  vi.mocked(doses.setDoseStatus).mockResolvedValue(row({ status: 'taken' }))
  h.invoke.mockResolvedValue({ data: null, error: new Error('offline') })
})

describe('checking a reminder as it rings (MT-152)', () => {
  const DAY = 86_400_000
  const extras = () => (h.ln.schedule.mock.calls.at(-1)![0].notifications as unknown as { extra: Record<string, unknown> }[]).map((n) => n.extra)

  it('each reminder carries what it needs to ask the server, with a token fetched once and kept', async () => {
    h.invoke.mockResolvedValue({ data: { token: 't1', exp: NOW + 14 * DAY, actToken: 'a1' }, error: null })
    await r.syncReminders()
    expect(h.invoke).toHaveBeenCalledWith('reminder-check', { body: {} })
    for (const e of extras()) {
      expect(e.check).toEqual({ url: expect.stringMatching(/\/functions\/v1\/reminder-check$/), apikey: expect.any(String), token: 't1' })
      // MT-176: what the Taken/Snooze buttons send a tap with
      expect(e.act).toEqual({ url: expect.stringMatching(/\/functions\/v1\/reminder-act$/), apikey: expect.any(String), token: 'a1' })
    }
    await r.syncReminders()
    expect(h.invoke).toHaveBeenCalledTimes(1)
  })

  it('renews the token while it still covers the planned week, keeping the old one if that fails', async () => {
    localStorage.setItem('medtracker-reminder-check', JSON.stringify({ token: 'old', exp: NOW + 7.5 * DAY, actToken: 'olda' }))
    await r.syncReminders()
    expect(h.invoke).toHaveBeenCalledTimes(1)
    expect(extras()[0].check).toMatchObject({ token: 'old' })
    h.invoke.mockResolvedValue({ data: { token: 'new', exp: NOW + 14 * DAY, actToken: 'newa' }, error: null })
    await r.syncReminders()
    expect(extras()[0].check).toMatchObject({ token: 'new' })
    expect(extras()[0].act).toMatchObject({ token: 'newa' })
  })

  it('a token kept before the act token existed is renewed to get one; a server without it leaves reminders with no act (MT-176)', async () => {
    localStorage.setItem('medtracker-reminder-check', JSON.stringify({ token: 'old', exp: NOW + 14 * DAY }))
    h.invoke.mockResolvedValue({ data: { token: 'new', exp: NOW + 14 * DAY }, error: null }) // an older server
    await r.syncReminders()
    expect(h.invoke).toHaveBeenCalledTimes(1)
    expect(extras()[0].check).toMatchObject({ token: 'new' })
    expect(extras()[0]).not.toHaveProperty('act')
    await r.syncReminders()
    expect(h.invoke).toHaveBeenCalledTimes(1) // not asked again on every sync
    expect(extras()[0]).not.toHaveProperty('act')
  })

  it('rings without asking when there is no token (signed out, never online, mock backend)', async () => {
    await r.syncReminders()
    expect(extras()[0]).not.toHaveProperty('check')
    h.invoke.mockRejectedValue(new Error('fetch failed'))
    await r.syncReminders()
    expect(extras()[0]).not.toHaveProperty('check')
  })

  it('sign-out forgets the token', async () => {
    h.invoke.mockResolvedValue({ data: { token: 't1', exp: NOW + 14 * DAY }, error: null })
    await r.syncReminders()
    await r.forgetReminders()
    expect(localStorage.getItem('medtracker-reminder-check')).toBeNull()
  })
})

describe('syncReminders', () => {
  it('schedules the planned doses on the dose channel with the Taken/Snooze buttons', async () => {
    await r.syncReminders()
    expect(h.ln.schedule).toHaveBeenCalledTimes(1)
    const [n] = h.ln.schedule.mock.calls[0][0].notifications as Record<string, unknown>[]
    // The snooze length rides along for a Snooze tapped while the app is closed (MT-145).
    expect(n).toMatchObject({ channelId: 'dose-reminders', actionTypeId: 'dose', extra: { medId: 'm1', scheduledFor: DUE, snoozeMinutes: 5 } })
    expect(h.pending).toHaveLength(7 * 6) // each dose plus its 5 repeats
  })

  it('repeats every snooze length after the dose time and keeps them once it has rung', async () => {
    const at = (c: unknown[][]) => (c[0] as { notifications: { id: number; schedule?: { at: Date } }[] }[])[0].notifications
    await r.syncReminders()
    const first = at(h.ln.schedule.mock.calls).filter((n) => n.schedule!.at.getTime() <= Date.parse(DUE) + 25 * 60_000)
    expect(first.map((n) => n.schedule!.at.getTime() - Date.parse(DUE))).toEqual([0, 5, 10, 15, 20, 25].map((m) => m * 60_000))
    vi.setSystemTime(Date.parse(DUE) + 7 * 60_000) // rang, and its first repeat too
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    h.ln.schedule.mockClear()
    await r.syncReminders()
    const left = at(h.ln.schedule.mock.calls).filter((n) => n.schedule!.at.getTime() <= Date.parse(DUE) + 25 * 60_000)
    expect(left.map((n) => n.id)).toEqual([2, 3, 4, 5].map((k) => reminderId('m1', DUE, k)))
  })

  it('a dose and its repeats share one group, so a repeat replaces the shown reminder (MT-125)', async () => {
    await r.syncReminders()
    const ns = h.ln.schedule.mock.calls[0][0].notifications as { id: number; group?: string; extra: { scheduledFor: string } }[]
    const tonight = ns.filter((n) => n.extra.scheduledFor === DUE)
    expect(tonight).toHaveLength(6)
    expect(new Set(tonight.map((n) => n.group))).toEqual(new Set([`dose-${reminderId('m1', DUE)}`]))
    const other = ns.find((n) => n.extra.scheduledFor !== DUE)!
    expect(other.group).not.toBe(tonight[0].group) // another dose keeps its own notification
  })

  // Android lists a shown reminder with its group but not its `extra` (MT-147).
  const shownRepeat = { id: reminderId('m1', DUE, 2), title: 'Time for A', body: '', group: `dose-${reminderId('m1', DUE)}` }

  it.each(['taken', 'skipped'] as const)('a dose marked %s in the app clears its shown reminder (MT-147)', async (status) => {
    vi.setSystemTime(Date.parse(DUE) + 12 * 60_000)
    vi.mocked(doses.listDoses).mockResolvedValue([row({ status })])
    h.ln.getDeliveredNotifications.mockResolvedValueOnce({ notifications: [shownRepeat] } as never)
    await r.syncReminders()
    expect(h.ln.removeDeliveredNotifications).toHaveBeenCalledWith({ notifications: [shownRepeat] })
  })

  it('keeps a shown reminder while its dose is still due, and leaves non-dose notifications alone', async () => {
    vi.setSystemTime(Date.parse(DUE) + 12 * 60_000)
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    const test = { id: 1, title: 'Test', body: '' }
    h.ln.getDeliveredNotifications.mockResolvedValueOnce({ notifications: [shownRepeat, test] } as never)
    await r.syncReminders()
    expect(h.ln.removeDeliveredNotifications).not.toHaveBeenCalled()
  })

  it('a dose already past when the phone first plans gets no repeats', async () => {
    vi.setSystemTime(Date.parse(DUE) + 7 * 60_000)
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    await r.syncReminders()
    const ids = h.ln.schedule.mock.calls[0][0].notifications.map((n) => n.id)
    expect(ids).not.toContain(reminderId('m1', DUE, 2))
  })

  it('turning reminders off forgets what rang, so turning on again does not repeat old doses', async () => {
    await r.syncReminders()
    await r.setRemindersEnabled(false)
    expect(localStorage.getItem('medtracker-reminder-rung')).toBeNull()
  })

  it('does nothing without notification permission', async () => {
    h.ln.checkPermissions.mockResolvedValueOnce({ display: 'denied' })
    await r.syncReminders()
    expect(h.ln.schedule).not.toHaveBeenCalled()
  })

  it('a failed schedule keeps the reminders already set', async () => {
    h.pending.push({ id: 1 }, { id: 2 })
    h.ln.schedule.mockRejectedValueOnce(new Error('plugin'))
    await expect(r.syncReminders()).rejects.toThrow('plugin')
    expect(h.ln.cancel).not.toHaveBeenCalled()
    expect(h.pending).toHaveLength(2)
  })

  it('cancels reminders no longer in the plan', async () => {
    h.pending.push({ id: 1 })
    await r.syncReminders()
    expect(h.ln.cancel).toHaveBeenCalledWith({ notifications: [{ id: 1 }] })
  })

  it('sign-out during a sync in flight leaves nothing scheduled', async () => {
    let release!: (m: Medication[]) => void
    vi.mocked(meds.listMeds).mockReturnValueOnce(new Promise((res) => (release = res)))
    const sync = r.syncReminders()
    await until(() => vi.mocked(meds.listMeds).mock.calls.length > 0)
    const forget = r.forgetReminders()
    release([med])
    await Promise.all([sync, forget])
    expect(h.ln.schedule).not.toHaveBeenCalled()
    expect(h.pending).toEqual([])
    expect(h.ln.removeAllDeliveredNotifications).toHaveBeenCalled()
  })

  it('sign-out clears at once even while a sync is stuck on the network', async () => {
    h.pending.push({ id: 1 })
    localStorage.setItem('medtracker-reminder-snoozes', '{"1":9999999999999}')
    let release!: (m: Medication[]) => void
    vi.mocked(meds.listMeds).mockReturnValueOnce(new Promise((res) => (release = res))) // stuck until released
    const sync = r.syncReminders()
    await until(() => vi.mocked(meds.listMeds).mock.calls.length > 0)
    await r.forgetReminders()
    expect(h.pending).toEqual([])
    expect(h.ln.removeAllDeliveredNotifications).toHaveBeenCalled()
    expect(localStorage.getItem('medtracker-reminder-snoozes')).toBeNull()
    release([med]) // the late sync still schedules nothing
    await sync
    await r.syncReminders()
    expect(h.pending).toEqual([])
  })

  it('turning reminders off during a sync in flight leaves nothing scheduled', async () => {
    let release!: (m: Medication[]) => void
    vi.mocked(meds.listMeds).mockReturnValueOnce(new Promise((res) => (release = res)))
    const sync = r.syncReminders()
    await until(() => vi.mocked(meds.listMeds).mock.calls.length > 0)
    const off = r.setRemindersEnabled(false)
    release([med])
    await Promise.all([sync, off])
    expect(h.pending).toEqual([])
  })
})

describe('notification buttons', () => {
  beforeEach(async () => {
    await r.startReminders()
    vi.clearAllMocks()
  })

  it('Taken marks the dose', async () => {
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    await tap('taken')
    expect(doses.setDoseStatus).toHaveBeenCalledWith('d1', 'taken', new Date(NOW).toISOString())
    expect(localStorage.getItem('medtracker-reminder-actions')).toBeNull()
  })

  it('Taken with no dose row yet is kept and sent on a later sync', async () => {
    await tap('taken')
    expect(doses.setDoseStatus).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem('medtracker-reminder-actions')!)).toHaveLength(1)
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    await r.syncReminders()
    expect(doses.setDoseStatus).toHaveBeenCalledWith('d1', 'taken', new Date(NOW).toISOString())
    expect(localStorage.getItem('medtracker-reminder-actions')).toBeNull()
  })

  it('Taken the server did not save (dose changed) is kept and tried again', async () => {
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    vi.mocked(doses.setDoseStatus).mockResolvedValue(null)
    await tap('taken')
    expect(JSON.parse(localStorage.getItem('medtracker-reminder-actions')!)).toHaveLength(1)
    vi.mocked(doses.setDoseStatus).mockResolvedValue(row({ status: 'taken' }))
    await r.syncReminders()
    expect(doses.setDoseStatus).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem('medtracker-reminder-actions')).toBeNull()
  })

  it('Snooze rings again after the profile snooze even when the server is unreachable', async () => {
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    vi.mocked(doses.snoozeDose).mockRejectedValue(new Error('offline'))
    vi.setSystemTime(Date.parse(DUE) + 60_000) // the reminder fired a minute ago
    await tap('snooze')
    expect(doses.snoozeDose).toHaveBeenCalledWith('d1', 5)
    const ats = h.ln.schedule.mock.calls.flatMap((c) => c[0].notifications.map((n) => n.schedule!.at.getTime()))
    expect(ats).toContain(Date.parse(DUE) + 6 * 60_000)
    expect(JSON.parse(localStorage.getItem('medtracker-reminder-actions')!)).toHaveLength(1) // retried later
  })

  it('Snooze on a repeat snoozes the dose', async () => {
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    vi.setSystemTime(Date.parse(DUE) + 11 * 60_000) // the second repeat just rang
    await tap('snooze', 2)
    expect(doses.snoozeDose).toHaveBeenCalledWith('d1', 5)
    expect(JSON.parse(localStorage.getItem('medtracker-reminder-snoozes')!)).toEqual({ [reminderId('m1', DUE)]: Date.parse(DUE) + 16 * 60_000 })
  })

  it('a tap shows on open screens at once, before the server is asked (MT-150)', async () => {
    let answer!: (d: DoseEvent[]) => void
    vi.mocked(doses.listDoses).mockReturnValue(new Promise((res) => (answer = res)))
    const told = vi.fn()
    window.addEventListener(r.REMINDER_ACTED, told)
    h.act({ actionId: 'taken', notification: { id: reminderId('m1', DUE), title: '', body: '', extra: { medId: 'm1', scheduledFor: DUE } } })
    await until(() => told.mock.calls.length > 0)
    expect(told).toHaveBeenCalled()
    expect(doses.setDoseStatus).not.toHaveBeenCalled()
    expect(r.withKeptTaps([row()])).toEqual([row({ status: 'taken', acted_at: new Date(NOW).toISOString() })])
    answer([row()])
    await r.syncReminders()
    window.removeEventListener(r.REMINDER_ACTED, told)
    expect(doses.setDoseStatus).toHaveBeenCalledWith('d1', 'taken', new Date(NOW).toISOString())
    expect(r.withKeptTaps([row()])).toEqual([row()]) // sent: what the server says counts again
  })

  it('two Taken taps sent in one sync each keep the time they were tapped (MT-159)', async () => {
    const tapMed = (medId: string) =>
      h.act({ actionId: 'taken', notification: { id: reminderId(medId, DUE), title: '', body: '', extra: { medId, scheduledFor: DUE } } })
    tapMed('m1') // no dose rows yet: both taps wait for a later sync
    await r.syncReminders()
    vi.setSystemTime(NOW + 98 * 60_000)
    tapMed('m2')
    await r.syncReminders()
    expect(doses.setDoseStatus).not.toHaveBeenCalled()
    vi.setSystemTime(NOW + 120 * 60_000)
    vi.mocked(doses.listDoses).mockResolvedValue([row(), row({ id: 'd2', medication_id: 'm2' })])
    await r.syncReminders()
    expect(doses.setDoseStatus).toHaveBeenCalledWith('d1', 'taken', new Date(NOW).toISOString())
    expect(doses.setDoseStatus).toHaveBeenCalledWith('d2', 'taken', new Date(NOW + 98 * 60_000).toISOString())
  })
})

describe('withKeptTaps', () => {
  const keep = (a: object) => localStorage.setItem('medtracker-reminder-actions', JSON.stringify([{ medId: 'm1', scheduledFor: DUE, minutes: 10, at: NOW, ...a }]))
  const other = row({ id: 'd2', scheduled_for: '2026-10-21T12:00:00.000Z' })

  it('a kept Snooze shows when the dose rings again', () => {
    keep({ action: 'snooze' })
    expect(r.withKeptTaps([row(), other])).toEqual([row({ snoozed_until: new Date(NOW + 10 * 60_000).toISOString() }), other])
  })

  it('matches the dose time however the server writes it, and leaves a dose no longer due alone', () => {
    keep({ action: 'taken' })
    expect(r.withKeptTaps([row({ scheduled_for: '2026-10-21T00:00:00+00:00' })])[0].status).toBe('taken')
    expect(r.withKeptTaps([row({ status: 'skipped' })])).toEqual([row({ status: 'skipped' })])
  })
})

describe('notification buttons with the app closed (MT-145)', () => {
  const kept = (actionId: string, actedAt: number) => ({
    actionId,
    actedAt,
    notification: { id: reminderId('m1', DUE), title: '', body: '', extra: { medId: 'm1', scheduledFor: DUE } },
  })
  const settle = async () => {
    await until(() => localStorage.getItem('medtracker-reminder-actions') !== null || vi.mocked(doses.setDoseStatus).mock.calls.length > 0)
    await r.syncReminders()
  }

  it('a Taken tapped while the app was closed is sent when it starts', async () => {
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    h.taps.push(kept('taken', Date.parse(DUE) + 60_000))
    await r.startReminders()
    await settle()
    expect(doses.setDoseStatus).toHaveBeenCalledWith('d1', 'taken', new Date(Date.parse(DUE) + 60_000).toISOString()) // the tap's time, not the app's start
    expect(h.taps).toEqual([])
  })

  it('a Taken tapped days before the app opens is still sent, though the dose already reads Missed', async () => {
    const tappedAt = Date.parse(DUE) + 60_000
    vi.setSystemTime(tappedAt + 3 * 86_400_000) // the app wasn't opened for 3 days
    vi.mocked(doses.listDoses).mockResolvedValue([row({ status: 'missed' })])
    h.taps.push(kept('taken', tappedAt))
    await r.startReminders()
    await settle()
    expect(doses.setDoseStatus).toHaveBeenCalledWith('d1', 'taken', new Date(tappedAt).toISOString())
    expect(localStorage.getItem('medtracker-reminder-actions')).toBeNull()
  })

  it('a Taken older than 30 days is dropped unsent', async () => {
    vi.setSystemTime(Date.parse(DUE) + 31 * 86_400_000)
    vi.mocked(doses.listDoses).mockResolvedValue([row({ status: 'missed' })])
    h.taps.push(kept('taken', Date.parse(DUE)))
    await r.startReminders()
    await settle()
    expect(doses.setDoseStatus).not.toHaveBeenCalled()
    expect(localStorage.getItem('medtracker-reminder-actions')).toBeNull()
  })

  it('a Snooze tapped while the app was closed counts from the tap, not from when the app opens', async () => {
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    vi.mocked(doses.snoozeDose).mockRejectedValue(new Error('offline'))
    vi.setSystemTime(Date.parse(DUE) + 3 * 60_000)
    h.taps.push(kept('snooze', Date.parse(DUE) + 60_000))
    await r.startReminders()
    await settle()
    expect(JSON.parse(localStorage.getItem('medtracker-reminder-snoozes')!)).toEqual({ [reminderId('m1', DUE)]: Date.parse(DUE) + 6 * 60_000 })
  })

  it('a tap while the app is in the background is taken when the phone says one is waiting', async () => {
    await r.startReminders()
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    h.taps.push(kept('taken', Date.parse(DUE)))
    h.listeners.reminderActionsWaiting?.({})
    await settle()
    expect(doses.setDoseStatus).toHaveBeenCalledWith('d1', 'taken', DUE)
  })

  it('the phone forgets a tap only once the app has saved it', async () => {
    h.taps.push(kept('taken', Date.parse(DUE)))
    let saved = false
    h.ln.forgetReminderActions.mockImplementationOnce(async () => {
      saved = localStorage.getItem('medtracker-reminder-actions') !== null
    })
    await r.startReminders()
    await until(() => h.ln.forgetReminderActions.mock.calls.length > 0)
    expect(saved).toBe(true)
    expect(h.ln.forgetReminderActions).toHaveBeenCalledWith({ upTo: Date.parse(DUE) })
  })

  it('a tap the phone still has (forgetting failed) is not saved twice', async () => {
    h.ln.forgetReminderActions.mockRejectedValue(new Error('bridge gone'))
    h.taps.push(kept('taken', Date.parse(DUE)))
    await r.startReminders()
    h.listeners.reminderActionsWaiting?.({})
    h.listeners.reminderActionsWaiting?.({})
    await until(() => h.ln.forgetReminderActions.mock.calls.length >= 3)
    expect(JSON.parse(localStorage.getItem('medtracker-reminder-actions')!)).toHaveLength(1)
    h.ln.forgetReminderActions.mockReset()
  })

  it('an installed app without the background buttons still starts', async () => {
    h.ln.reminderActions.mockRejectedValueOnce(new Error('not implemented'))
    await expect(r.startReminders()).resolves.toBeUndefined()
  })
})

describe('a tap the phone already sent to the server (MT-176)', () => {
  const sentTap = (actionId: string, actedAt: number) => ({
    actionId,
    actedAt,
    sent: true,
    notification: { id: reminderId('m1', DUE), title: '', body: '', extra: { medId: 'm1', scheduledFor: DUE } },
  })
  const ACTIONS = 'medtracker-reminder-actions'
  const tappedAt = Date.parse(DUE) + 60_000
  const settle = async () => {
    await until(() => localStorage.getItem(ACTIONS) !== null || vi.mocked(doses.listDoses).mock.calls.length > 1)
    await r.syncReminders()
  }
  const open = async (taps: unknown[]) => {
    h.taps.push(...taps)
    await r.startReminders()
    await settle()
  }

  afterEach(() => {
    net.fresh = true
  })

  it('on cached data, a sent Taken is not sent again and shows as taken over the cached list', async () => {
    net.fresh = false
    vi.mocked(doses.listDoses).mockResolvedValue([row()]) // cached before the tap
    await open([sentTap('taken', tappedAt)])
    expect(doses.setDoseStatus).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem(ACTIONS)!)).toEqual([expect.objectContaining({ action: 'taken', sent: true, at: tappedAt })])
    expect(r.withKeptTaps([row()])[0]).toMatchObject({ status: 'taken', acted_at: new Date(tappedAt).toISOString() })
    expect(h.taps).toEqual([]) // the phone may forget it: the app holds it now
  })

  it('on cached data, even online, a sent Taken stays until the server itself has answered', async () => {
    net.fresh = false // listDoses fell back to a cache that predates the tap
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    await open([sentTap('taken', tappedAt)])
    await r.syncReminders()
    expect(JSON.parse(localStorage.getItem(ACTIONS)!)).toHaveLength(1)
    expect(r.withKeptTaps([row()])[0]).toMatchObject({ status: 'taken' })
  })

  it('a slow server: plans from saved data at once, and drops a sent Taken when it answers (MT-199)', async () => {
    net.fresh = false
    let answer!: (rows: DoseEvent[]) => void
    const late = new Promise<DoseEvent[]>((res) => (answer = res))
    vi.mocked(doses.listDoses).mockImplementation((_f, _t, opts) => (opts?.wait ? late : Promise.resolve([row()])))
    await open([sentTap('taken', tappedAt)])
    expect(h.ln.schedule).toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem(ACTIONS)!)).toHaveLength(1)
    answer(Object.assign([row({ status: 'taken' })], { fresh: true }))
    await vi.waitFor(() => expect(localStorage.getItem(ACTIONS)).toBeNull())
  })

  it('with fresh server data, a sent Taken is dropped: the server has it', async () => {
    vi.mocked(doses.listDoses).mockResolvedValue([row({ status: 'taken', acted_at: new Date(tappedAt).toISOString() })])
    await open([sentTap('taken', tappedAt)])
    expect(doses.setDoseStatus).not.toHaveBeenCalled()
    expect(localStorage.getItem(ACTIONS)).toBeNull()
  })

  it('with fresh server data, a sent Taken undone on another device since is dropped and reads pending', async () => {
    vi.mocked(doses.listDoses).mockResolvedValue([row()]) // the server says pending
    await open([sentTap('taken', tappedAt)])
    expect(doses.setDoseStatus).not.toHaveBeenCalled()
    expect(localStorage.getItem(ACTIONS)).toBeNull()
    expect(r.withKeptTaps([row()])).toEqual([row()])
  })

  it('a sent Snooze is not sent again; kept on cached data, dropped on fresh server data', async () => {
    net.fresh = false
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    vi.setSystemTime(tappedAt + 1000)
    await open([sentTap('snooze', tappedAt)])
    expect(doses.snoozeDose).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem(ACTIONS)!)).toHaveLength(1)
    net.fresh = true
    await r.syncReminders()
    expect(doses.snoozeDose).not.toHaveBeenCalled()
    expect(localStorage.getItem(ACTIONS)).toBeNull()
  })

  it('still re-plans reminders after a sent tap', async () => {
    vi.mocked(doses.listDoses).mockResolvedValue([row({ status: 'taken' })])
    await open([sentTap('taken', tappedAt)])
    expect(h.ln.schedule).toHaveBeenCalled()
  })

  it('a tap not marked sent is sent as before', async () => {
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    await open([{ ...sentTap('taken', tappedAt), sent: undefined }])
    expect(doses.setDoseStatus).toHaveBeenCalledWith('d1', 'taken', new Date(tappedAt).toISOString())
  })
})

describe('switching to the live-site app', () => {
  it('reminders off with alarms still set from the old build: clears them on start', async () => {
    localStorage.removeItem('medtracker-reminders-on')
    h.pending.push({ id: 1 }, { id: 2 })
    await r.startReminders()
    expect(h.pending).toEqual([])
  })

  it('reminders on: keeps what is scheduled', async () => {
    h.pending.push({ id: 1 })
    await r.startReminders()
    expect(h.ln.cancel).not.toHaveBeenCalled()
    expect(h.pending).toEqual([{ id: 1 }])
  })

  it('a Taken tap on an old alarm is kept and sent once reminders are turned on', async () => {
    localStorage.removeItem('medtracker-reminders-on')
    await r.startReminders()
    vi.mocked(doses.listDoses).mockResolvedValue([row()])
    await tap('taken')
    expect(doses.setDoseStatus).not.toHaveBeenCalled()
    await r.setRemindersEnabled(true)
    expect(doses.setDoseStatus).toHaveBeenCalledWith('d1', 'taken', new Date(NOW).toISOString())
  })
  it('a tap with a malformed dose reference is not kept', async () => {
    await r.startReminders()
    for (const extra of [{ medId: 'm1', scheduledFor: 'not a date' }, { medId: 42, scheduledFor: DUE }, { medId: '', scheduledFor: DUE }]) {
      h.act({ actionId: 'taken', notification: { id: 1, title: '', body: '', extra } })
      await r.syncReminders()
    }
    expect(localStorage.getItem('medtracker-reminder-actions')).toBeNull()
    expect(doses.setDoseStatus).not.toHaveBeenCalled()
  })
})
