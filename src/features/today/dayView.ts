import type { DoseEvent, Medication, Schedule } from '../../lib/types'
import { avgDosesPerDay, daysLeft, refillState } from '../../lib/refill'
import { timeText, upcomingDoses } from '../meds/summary'
import { addDays, timeLabel } from './dayRange'

/** Doses grouped by their local time label, in the order they arrive. */
export function groupByTime(doses: DoseEvent[], tz: string) {
  const groups = new Map<string, DoseEvent[]>()
  for (const d of doses) {
    const key = timeLabel(d.scheduled_for, tz)
    groups.set(key, [...(groups.get(key) ?? []), d])
  }
  return groups
}

/** Dose rows exist only through tomorrow; a later day previews its schedule until paused or stopped. */
export const isPreviewDay = (today: string | null, selected: string | null) =>
  !!today && !!selected && selected > addDays(today, 1)

export function upcomingByTime(meds: Medication[], schedules: Schedule[], day: string) {
  const upcoming = new Map<string, Medication[]>()
  for (const { med, time } of upcomingDoses(meds, schedules, day)) {
    upcoming.set(timeText(time), [...(upcoming.get(timeText(time)) ?? []), med])
  }
  return upcoming
}

/** Meds running low on stock, with the days they have left. */
export function lowStock(meds: Medication[], schedules: Schedule[]) {
  return meds.flatMap((m) => {
    const own = schedules.filter((s) => s.medication_id === m.id)
    if (refillState(m, own) !== 'low') return []
    const left = daysLeft(m.stock, m.units_per_dose, own.reduce((n, s) => n + avgDosesPerDay(s), 0))
    return [{ id: m.id, name: m.name, daysLeft: left }]
  })
}
