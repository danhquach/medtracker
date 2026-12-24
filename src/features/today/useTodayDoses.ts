import { useCallback, useEffect, useRef, useState } from 'react'
import { listDoses, setDoseStatus, snoozeDose, STALE_DOSE } from '../../data/doses'
import { listMeds, listSchedules } from '../../data/meds'
import { subscribe } from '../../data/offline/sync'
import { useDataVersion } from '../../data/useDataVersion'
import type { DoseEvent, DoseStatus, Medication, Profile, Schedule } from '../../lib/types'
import { REMINDER_ACTED, withKeptTaps } from '../../native/reminders'
import { closeDoseNotification, closeStaleNotifications } from '../../push/closeStale'
import { localDayRange } from './dayRange'
import { errorText } from '../../lib/errorText'

/** Loads the meds, schedules and doses of the selected day, and owns the dose actions on them. */
export function useTodayDoses(opts: {
  selected: string | null
  tz: string | undefined
  setClock: (ms: number) => void
  rollover: () => void
  refreshNotifications: () => void
}) {
  const { selected, tz, setClock, rollover, refreshNotifications } = opts
  const [meds, setMeds] = useState<Medication[]>([])
  const [schedules, setSchedules] = useState<Schedule[]>([])
  const [doses, setDoses] = useState<DoseEvent[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [online, setOnline] = useState(true)
  useEffect(() => subscribe((s) => setOnline(s.online)), [])

  const version = useDataVersion()
  const latest = useRef({ selected, tz })
  const requestId = useRef(0)
  useEffect(() => {
    latest.current = { selected, tz }
  })

  // Only the most recent request may write state.
  const load = useCallback(
    (day: string, zone: string) => {
      const id = ++requestId.current
      const { from, to } = localDayRange(day, zone)
      return Promise.all([listMeds(), listSchedules(), listDoses(from, to)]).then(
        ([m, s, d]) => {
          if (id !== requestId.current) return
          setMeds(m)
          setSchedules(s)
          setDoses(withKeptTaps(d)) // a notification tap the server hasn't got yet still shows (MT-150)
          setClock(Date.now()) // due / snoozed-until are judged against the time of the last load
          setLoaded(true)
          setError(null)
        },
        (e: unknown) => {
          if (id === requestId.current) setError(errorText(e, 'Could not load doses'))
        },
      )
    },
    [setClock],
  )

  useEffect(() => {
    if (tz && selected) load(selected, tz)
  }, [tz, selected, load, version])

  // Applies on screen right away; the reload afterwards confirms it (or reverts it on failure).
  const act = useCallback(
    async (dose: DoseEvent, status: DoseStatus) => {
      requestId.current++ // an older in-flight load must not undo the change
      const actedAt = new Date().toISOString()
      setDoses((ds) => ds.map((d) => (d.id === dose.id ? { ...d, status, acted_at: actedAt } : d)))
      let failed: string | null = null
      try {
        if (!(await setDoseStatus(dose.id, status))) failed = STALE_DOSE
        else if (status !== 'pending') void closeDoseNotification(dose.id) // an undone dose is due again
      } catch (e) {
        failed = errorText(e, 'Could not update dose')
      }
      const { selected: day, tz: zone } = latest.current
      if (day && zone) await load(day, zone)
      if (failed) setError(failed) // after the reload, which clears errors
    },
    [load],
  )

  // Needs the server (it sends the next reminder), so it is never queued offline.
  const snooze = useCallback(
    async (dose: DoseEvent, minutes: Profile['snooze_minutes']) => {
      requestId.current++
      const until = new Date(Date.now() + minutes * 60_000).toISOString()
      setDoses((ds) => ds.map((d) => (d.id === dose.id ? { ...d, snoozed_until: until } : d)))
      let failed: string | null = null
      try {
        if (!(await snoozeDose(dose.id, minutes))) failed = STALE_DOSE
        else void closeDoseNotification(dose.id) // it comes back when the snooze ends
      } catch (e) {
        failed = errorText(e, 'Could not snooze dose')
      }
      const { selected: day, tz: zone } = latest.current
      if (day && zone) await load(day, zone)
      if (failed) setError(failed)
    },
    [load],
  )

  // Coming back to the app: refresh, then drop notifications for doses that are no longer pending
  // (e.g. marked Taken on another device). Pending set is independent of the selected day.
  useEffect(() => {
    async function onVisible() {
      if (document.visibilityState !== 'visible') return
      rollover()
      const { selected: day, tz: zone } = latest.current
      if (day && zone) load(day, zone)
      refreshNotifications()
      try {
        const now = Date.now()
        const recent = await listDoses(new Date(now - 48 * 3_600_000).toISOString(), new Date(now + 24 * 3_600_000).toISOString())
        await closeStaleNotifications(new Set(recent.filter((d) => d.status === 'pending').map((d) => d.id)))
      } catch {
        // best-effort; stale notifications are harmless
      }
    }
    // Taken/Snooze on an Android app notification: on screen at once, then confirmed by the reload.
    function onActed() {
      setDoses(withKeptTaps)
      void onVisible()
    }
    void onVisible() // cold open counts as becoming visible
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener(REMINDER_ACTED, onActed)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener(REMINDER_ACTED, onActed)
    }
  }, [load, refreshNotifications, rollover])

  return { meds, schedules, doses, loaded, error, online, act, snooze }
}
