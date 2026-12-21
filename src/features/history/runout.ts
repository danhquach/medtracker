import type { DoseEvent, Medication, Schedule } from '../../lib/types'
import { upcomingDoses } from '../meds/summary'
import { addDays } from '../today/dayRange'
import { dayOf } from './status'

/** How far ahead the calendar looks, matching nextDoseText. */
export const HORIZON_DAYS = 366

/** Fractional stock (0.1 mL doses) drifts in floating point: 0.3 - 0.1 - 0.1 - 0.1 is not exactly 0. */
const EPS = 1e-9

export interface PlannedDose {
  medId: string
  date: string // local 'YYYY-MM-DD'
  time: string // 'HH:MM'
  /** The last dose the stock covers: a refill is needed after it. */
  last: boolean
}

export interface RunOutPlan {
  /** Doses from the day after tomorrow on; today and tomorrow are real dose rows. */
  planned: PlannedDose[]
  /** Set when the last covered dose is one of today's or tomorrow's real rows. */
  lastRowId: string | null
  /** Local day of the last covered dose, when stock runs out before the schedule ends. */
  lastDate: string | null
  /** Last day with a covered dose, for meds whose stock limits them (null: stock not counted). */
  finalDate: string | null
  /** Recurring and no stock count: planned doses on every reachable day, no marker. */
  unlimited: boolean
}

const NOTHING: RunOutPlan = { planned: [], lastRowId: null, lastDate: null, finalDate: null, unlimited: false }

/**
 * Walks a med's stock forward. medications.stock is what is left now (a Taken dose already took
 * its units), so the pending dose rows of today and tomorrow are consumed first, in time order,
 * then each scheduled dose from the day after tomorrow (the server only creates rows through
 * tomorrow). A dose is covered only while the stock holds a full dose; the last covered one is
 * the "last dose" and nothing after it is planned. A schedule end date stops the walk with no
 * marker. Paused meds and as-needed-only meds plan nothing.
 *
 * Agreement with "about N days left" (daysLeft = stock / units per day) for a daily schedule:
 * the last covered day is today + floor(daysLeft) - 1 while today's doses are still pending, and
 * today + floor(daysLeft) once they are all taken (they have already left the stock). So it is
 * within one day of the Needs attention figure.
 */
export function planRunOut(
  med: Medication,
  schedules: Schedule[],
  rows: DoseEvent[],
  today: string,
  tz: string,
): RunOutPlan {
  const own = schedules.filter((s) => s.medication_id === med.id && s.kind !== 'prn')
  if (med.paused || own.length === 0) return NOTHING
  const unlimited = med.stock === null
  const need = med.units_per_dose
  let left = med.stock ?? Infinity
  let exhausted = false
  let last: { date: string; rowId?: string } | null = null
  const planned: PlannedDose[] = []

  const tomorrow = addDays(today, 1)
  const pending = rows
    .filter((d) => d.medication_id === med.id && d.status === 'pending' && [today, tomorrow].includes(dayOf(d.scheduled_for, tz)))
    .sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for))
  for (const row of pending) {
    if (left + EPS < need) {
      exhausted = true
      break
    }
    left -= need
    last = { date: dayOf(row.scheduled_for, tz), rowId: row.id }
  }
  for (let i = 2; i <= HORIZON_DAYS && !exhausted; i++) {
    const date = addDays(today, i)
    for (const { time } of upcomingDoses([med], own, date)) {
      if (left + EPS < need) {
        exhausted = true
        break
      }
      left -= need
      planned.push({ medId: med.id, date, time, last: false })
      last = { date }
    }
  }
  if (exhausted && last && !last.rowId) planned[planned.length - 1].last = true
  return {
    planned,
    lastRowId: exhausted ? (last?.rowId ?? null) : null,
    lastDate: exhausted ? (last?.date ?? null) : null,
    finalDate: unlimited ? null : (last?.date ?? null),
    unlimited,
  }
}

export function plannedByDay(plans: Iterable<RunOutPlan>): Map<string, PlannedDose[]> {
  const map = new Map<string, PlannedDose[]>()
  for (const p of plans)
    for (const d of p.planned) map.set(d.date, [...(map.get(d.date) ?? []), d])
  for (const list of map.values()) list.sort((a, b) => a.time.localeCompare(b.time))
  return map
}

/**
 * The last month the calendar pages to: the month of the latest run-out (or schedule end) among
 * meds limited by stock, never before next month while a med has no stock count, and next month
 * when no med can run out. Never beyond the horizon.
 */
export function lastMonth(plans: Iterable<RunOutPlan>, today: string): string {
  const next = addDays(`${today.slice(0, 7)}-01`, 32).slice(0, 7)
  let best = ''
  let any = false
  for (const p of plans) {
    if (p.unlimited) any = true
    else if (p.finalDate && p.finalDate.slice(0, 7) > best) best = p.finalDate.slice(0, 7)
  }
  const cap = addDays(today, HORIZON_DAYS).slice(0, 7)
  const wanted = best === '' ? next : any && best < next ? next : best
  return wanted < cap ? wanted : cap
}
