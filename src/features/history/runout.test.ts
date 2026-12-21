import { describe, expect, it } from 'vitest'
import { daysLeft, avgDosesPerDay } from '../../lib/refill'
import type { DoseEvent, Medication, Schedule } from '../../lib/types'
import { addDays } from '../today/dayRange'
import { HORIZON_DAYS, lastMonth, planRunOut, plannedByDay } from './runout'

const TZ = 'America/Toronto'
const TODAY = '2026-10-19' // a Monday
const med = (o: Partial<Medication> = {}) =>
  ({ id: 'm', name: 'Aspirin', stock: 10, units_per_dose: 1, paused: false, ...o }) as Medication
const sched = (o: Partial<Schedule> = {}) =>
  ({
    medication_id: 'm',
    kind: 'daily',
    times: ['09:00:00'],
    weekdays: null,
    interval_days: null,
    start_date: '2026-10-01',
    end_date: null,
    ...o,
  }) as Schedule
const row = (id: string, day: string, status: DoseEvent['status'] = 'pending', hour = 13) =>
  ({ id, medication_id: 'm', scheduled_for: `${day}T${hour}:00:00Z`, status }) as DoseEvent
const todayRow = row('t', TODAY)
const tomorrowRow = row('n', '2026-10-20')
const plan = (m: Medication, s: Schedule[], rows: DoseEvent[]) => planRunOut(m, s, rows, TODAY, TZ)

describe('planRunOut', () => {
  it('walks pending rows then planned doses and marks the last covered one', () => {
    const p = plan(med(), [sched()], [todayRow, tomorrowRow])
    expect(p.planned).toHaveLength(8) // Oct 21..28; rows took the first two units
    expect(p.planned.filter((d) => d.last)).toEqual([{ medId: 'm', date: '2026-10-28', time: '09:00', last: true }])
    expect(p.lastDate).toBe('2026-10-28')
    expect(p.lastRowId).toBeNull()
    expect(p.finalDate).toBe('2026-10-28')
  })

  it('marks a real row when the stock only reaches today or tomorrow', () => {
    const p = plan(med({ stock: 1 }), [sched()], [tomorrowRow, todayRow])
    expect(p.lastRowId).toBe('t')
    expect(p.lastDate).toBe(TODAY)
    expect(p.planned).toEqual([])
  })

  it('does not count taken, skipped or missed rows, nor rows beyond tomorrow', () => {
    const rows = [row('a', TODAY, 'taken'), row('b', TODAY, 'skipped', 14), row('c', '2026-10-18', 'pending'), row('d', '2026-10-21')]
    const p = plan(med({ stock: 2 }), [sched()], rows)
    expect(p.lastRowId).toBeNull()
    expect(p.planned.map((d) => d.date)).toEqual(['2026-10-21', '2026-10-22']) // nothing pending: stock covers 2 planned
  })

  it('follows units_per_dose and only covers a whole dose', () => {
    const p = plan(med({ stock: 5, units_per_dose: 2 }), [sched()], [])
    expect(p.planned.map((d) => d.date)).toEqual(['2026-10-21', '2026-10-22']) // 1 unit left is not a dose
    expect(p.lastDate).toBe('2026-10-22')
  })

  it('orders several times a day and several schedules by time', () => {
    const p = plan(med({ stock: 3 }), [sched({ times: ['21:00:00', '08:00:00'] }), sched({ times: ['12:00:00'] })], [])
    expect(p.planned.map((d) => `${d.date} ${d.time}`)).toEqual(['2026-10-21 08:00', '2026-10-21 12:00', '2026-10-21 21:00'])
    expect(p.planned[2].last).toBe(true)
  })

  it('shows nothing for paused or as-needed-only meds', () => {
    expect(plan(med({ paused: true }), [sched()], [todayRow]).planned).toEqual([])
    const prn = plan(med(), [sched({ kind: 'prn', times: [] })], [])
    expect(prn).toMatchObject({ planned: [], finalDate: null, unlimited: false })
  })

  it('plans every reachable day, with no marker, when there is no stock count', () => {
    const p = plan(med({ stock: null }), [sched()], [])
    expect(p.unlimited).toBe(true)
    expect(p.planned).toHaveLength(HORIZON_DAYS - 1)
    expect(p.planned.some((d) => d.last)).toBe(false)
    expect(p.lastDate).toBeNull()
  })

  it('stops at the schedule end date with no run-out marker even with stock left', () => {
    const p = plan(med({ stock: 100 }), [sched({ end_date: '2026-10-25' })], [])
    expect(p.planned.at(-1)?.date).toBe('2026-10-25')
    expect(p.planned.some((d) => d.last)).toBe(false)
    expect(p.lastDate).toBeNull()
    expect(p.finalDate).toBe('2026-10-25')
  })

  it('covers three 0.1 doses from 0.3 despite float error', () => {
    const p = plan(med({ stock: 0.3, units_per_dose: 0.1 }), [sched()], [])
    expect(p.planned.map((d) => d.date)).toEqual(['2026-10-21', '2026-10-22', '2026-10-23'])
    expect(p.lastDate).toBe('2026-10-23')
  })

  it('caps the walk at the horizon', () => {
    const p = plan(med({ stock: 5000 }), [sched()], [])
    expect(p.planned.at(-1)?.date).toBe(addDays(TODAY, HORIZON_DAYS))
    expect(p.lastDate).toBeNull()
    expect(p.finalDate).toBe(addDays(TODAY, HORIZON_DAYS))
  })

  // Agreement with Needs attention ("about floor(daysLeft) days left"): with today's dose still
  // pending the last covered day is today + floor(daysLeft) - 1; once it is taken (already out of
  // the stock) it is today + floor(daysLeft).
  it.each([1, 2, 5, 10, 31, 45])('daily, stock %i: last day matches daysLeft', (stock) => {
    const s = sched()
    const left = Math.floor(daysLeft(stock, 1, avgDosesPerDay(s))!)
    expect(plan(med({ stock }), [s], [todayRow, tomorrowRow]).lastDate).toBe(addDays(TODAY, left - 1))
    expect(plan(med({ stock }), [s], [row('t', TODAY, 'taken'), tomorrowRow]).lastDate).toBe(addDays(TODAY, left))
  })

  it('weekdays: last covered day matches daysLeft', () => {
    const s = sched({ kind: 'weekdays', weekdays: [1, 3, 5] })
    const left = Math.floor(daysLeft(4, 1, avgDosesPerDay(s))!) // 9
    const p = plan(med({ stock: 4 }), [s], [])
    expect(p.planned.map((d) => d.date)).toEqual(['2026-10-21', '2026-10-23', '2026-10-26', '2026-10-28'])
    expect(p.lastDate).toBe(addDays(TODAY, left))
  })

  it('interval: last covered day matches daysLeft', () => {
    const s = sched({ kind: 'interval', interval_days: 3, start_date: TODAY })
    const left = Math.floor(daysLeft(3, 1, avgDosesPerDay(s))!) // 9
    const p = plan(med({ stock: 3 }), [s], [])
    expect(p.planned.map((d) => d.date)).toEqual(['2026-10-22', '2026-10-25', '2026-10-28'])
    expect(p.lastDate).toBe('2026-10-28')
    expect(addDays(TODAY, left)).toBe('2026-10-28')
  })
})

describe('lastMonth', () => {
  const finite = (finalDate: string | null) => ({ planned: [], lastRowId: null, lastDate: finalDate, finalDate, unlimited: false })
  const unlimited = { ...finite(null), unlimited: true }
  it('allows next month when nothing can run out', () => {
    expect(lastMonth([], TODAY)).toBe('2026-11')
    expect(lastMonth([unlimited], TODAY)).toBe('2026-11')
  })
  it('goes to the latest run-out month, and not below next month beside an uncounted med', () => {
    expect(lastMonth([finite('2026-12-30'), finite('2026-11-02')], TODAY)).toBe('2026-12')
    expect(lastMonth([finite('2026-10-30')], TODAY)).toBe('2026-10')
    expect(lastMonth([finite('2026-10-30'), unlimited], TODAY)).toBe('2026-11')
  })
  it('never goes past the horizon', () => {
    expect(lastMonth([finite('2031-01-01')], TODAY)).toBe(addDays(TODAY, HORIZON_DAYS).slice(0, 7))
  })
})

describe('plannedByDay', () => {
  it('groups by day in time order', () => {
    const p = plan(med({ stock: 2 }), [sched({ times: ['21:00:00', '08:00:00'] })], [])
    const map = plannedByDay([p])
    expect([...map.keys()]).toEqual(['2026-10-21'])
    expect(map.get('2026-10-21')?.map((d) => d.time)).toEqual(['08:00', '21:00'])
  })
})
