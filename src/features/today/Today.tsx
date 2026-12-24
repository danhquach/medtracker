import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Notice } from '../../components/layout'
import { Empty, Loading } from '../../components/states'
import type { Medication } from '../../lib/types'
import { isGuest } from '../auth/auth'
import LoadError from '../auth/LoadError'
import { useProfileState } from '../auth/useProfile'
import { useSession } from '../auth/useSession'
import { deviceLabel, enablePushOnThisDevice } from '../../push/subscribe'
import { useDeviceNotificationState } from '../notifications/useDeviceNotificationState'
import { dayParam } from './dayRange'
import { groupByTime, isPreviewDay, lowStock, upcomingByTime } from './dayView'
import DoseRow, { UpcomingRow } from './DoseRow'
import NeedsAttention from './NeedsAttention'
import { useNextDueTick, useTodayClock } from './useTodayClock'
import { useTodayDoses } from './useTodayDoses'
import WeekStrip from './WeekStrip'
import { errorText } from '../../lib/errorText'

export default function Today() {
  const { profile, error: profileError, retry: retryProfile } = useProfileState()
  const { user } = useSession()
  const { state: notifications, refresh: refreshNotifications } = useDeviceNotificationState()
  const [enableError, setEnableError] = useState<string | null>(null)
  const tz = profile?.time_zone
  // A day other than today lives in the URL so the header can title it.
  const [params, setParams] = useSearchParams()
  const picked = dayParam(params.get('date'))

  const { clock, setClock, today, rollover } = useTodayClock(tz)
  const selected = picked ?? today
  const { meds, schedules, doses, loaded, error, online, act, snooze } = useTodayDoses({
    selected,
    tz,
    setClock,
    rollover,
    refreshNotifications,
  })
  useNextDueTick(doses, clock, rollover)

  const pick = useCallback(
    (day: string) => setParams(day === today ? {} : { date: day }, { replace: true }),
    [setParams, today],
  )

  // A picked day that has become today (midnight passed) drops back to the plain, following view.
  useEffect(() => {
    if (picked && picked === today) setParams({}, { replace: true })
  }, [picked, today, setParams])

  async function turnOn() {
    setEnableError(null)
    try {
      await enablePushOnThisDevice(deviceLabel())
    } catch (e) {
      setEnableError(errorText(e, 'Could not turn on notifications'))
    }
    refreshNotifications()
  }

  const guest = isGuest(user)
  const medById = new Map(meds.map((m) => [m.id, m]))
  const groups = groupByTime(doses, tz!)
  const preview = isPreviewDay(today, selected)
  const upcoming: Map<string, Medication[]> = preview ? upcomingByTime(meds, schedules, selected!) : new Map()
  const nothing = preview ? upcoming.size === 0 : doses.length === 0
  const taken = doses.filter((d) => d.status === 'taken').length

  return (
    <main>
      {today && selected && <WeekStrip today={today} selected={selected} onSelect={pick} />}
      {profileError && !profile && <LoadError message={profileError} onRetry={retryProfile} />}
      {error && <Notice tone="error">{error}</Notice>}
      {profile && !loaded && !error && <Loading />}
      {profile && loaded && nothing && !error && (
        <Empty action={meds.length === 0 && <Link to="/meds/new">Add a med</Link>}>Nothing scheduled for this day.</Empty>
      )}
      {!preview && doses.length > 0 && (
        <p className="progress" aria-live="polite">
          {taken} of {doses.length} taken
        </p>
      )}
      {[...upcoming].map(([time, rows]) => (
        <section key={time}>
          <h3>{time}</h3>
          <ul className="dose-list">
            {rows.map((m) => (
              <UpcomingRow key={m.id} med={m} />
            ))}
          </ul>
        </section>
      ))}
      {!preview &&
        [...groups].map(([time, rows]) => (
          <section key={time}>
            <h3>{time}</h3>
            <ul className="dose-list">
              {rows.map((d) => (
                <DoseRow
                  key={d.id}
                  dose={d}
                  med={medById.get(d.medication_id)}
                  tz={tz!}
                  onSet={(s) => act(d, s)}
                  snooze={
                    guest || !profile
                      ? undefined
                      : { now: clock, online, preset: profile.snooze_minutes, onSnooze: (m) => void snooze(d, m) }
                  }
                />
              ))}
            </ul>
          </section>
        ))}
      <NeedsAttention
        guest={guest}
        notifications={notifications}
        enableError={enableError}
        onTurnOn={turnOn}
        low={lowStock(meds, schedules)}
      />
    </main>
  )
}
