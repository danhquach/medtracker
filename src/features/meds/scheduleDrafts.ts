import type { Schedule } from '../../lib/types'
import type { FieldErrors, ScheduleDraft } from './validate'

const hhmm = (t: string) => t.slice(0, 5)

export const draftOf = (s: Schedule): ScheduleDraft => ({
  kind: s.kind,
  times: (s.times ?? []).map(hhmm),
  weekdays: s.weekdays ?? [],
  interval_days: s.interval_days?.toString() ?? '',
  start_date: s.start_date ?? '',
  end_date: s.end_date ?? '',
})

export const newSchedule = (): ScheduleDraft => ({
  kind: 'daily',
  times: ['09:00'],
  weekdays: [],
  interval_days: '',
  start_date: '',
  end_date: '',
})

/** This schedule's errors with the `<index>.` prefix stripped. */
export const scheduleErrors = (errors: FieldErrors, i: number): FieldErrors =>
  Object.fromEntries(
    Object.entries(errors)
      .filter(([k]) => k.startsWith(`${i}.`))
      .map(([k, v]) => [k.slice(`${i}.`.length), v]),
  )
