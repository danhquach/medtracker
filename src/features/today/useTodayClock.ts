import { useCallback, useEffect, useMemo, useState } from 'react'
import type { DoseEvent } from '../../lib/types'
import { localDayRange, todayIn } from './dayRange'

/** The screen's clock and today's date in the profile time zone; both roll over at midnight. */
export function useTodayClock(tz: string | undefined) {
  const [clock, setClock] = useState(() => Date.now())
  const today = useMemo(() => (tz ? todayIn(tz, clock) : null), [tz, clock])

  // The app can stay open across midnight: re-read the clock; the plain today view follows.
  const rollover = useCallback(() => setClock(Date.now()), [])

  useEffect(() => {
    if (!tz) return
    let timer: ReturnType<typeof setTimeout>
    const schedule = () => {
      const now = Date.now()
      const untilMidnight = Date.parse(localDayRange(todayIn(tz, now), tz).to) - now
      timer = setTimeout(() => {
        rollover()
        schedule()
      }, untilMidnight + 100)
    }
    schedule()
    return () => clearTimeout(timer)
  }, [tz, rollover])

  return { clock, setClock, today, rollover }
}

/** A dose becoming due or a snooze running out changes its row: re-read the clock at the next such
 * moment, while the page is visible (coming back re-reads it anyway). */
export function useNextDueTick(doses: DoseEvent[], clock: number, rollover: () => void) {
  useEffect(() => {
    const next = Math.min(
      ...doses
        .flatMap((d) => [d.status === 'pending' ? Date.parse(d.scheduled_for) : NaN, Date.parse(d.snoozed_until ?? '')])
        .filter((t) => t > clock),
    )
    if (next === Infinity) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = () => {
      clearTimeout(timer)
      timer = document.visibilityState === 'visible' ? setTimeout(rollover, Math.max(0, next - Date.now()) + 100) : undefined
    }
    arm()
    document.addEventListener('visibilitychange', arm)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', arm)
    }
  }, [doses, clock, rollover])
}
