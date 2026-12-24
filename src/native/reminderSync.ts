// Planning: replaces the phone's scheduled reminders with the plan from current data.
import { listDoses } from '../data/doses'
import { listMeds, listSchedules } from '../data/meds'
import { sameTime } from '../data/offline/ops'
import { fromServer } from '../data/offline/sync'
import { getProfile } from '../data/profile'
import { addDays, localDayRange, todayIn } from '../features/today/dayRange'
import { planReminders, reminderId } from './plan'
import { dropSentActions, sendSavedActions, sentActions } from './reminderActions'
import { ringCheck } from './reminderCheck'
import {
  ACTION_TYPE, CHANNEL, DAYS, RUNG_KEY, enqueue, isNativeApp, liveRung, liveSnoozes, plugin, remindersEnabled, write,
} from './reminderState'

export async function cancelAll(): Promise<void> {
  const { LocalNotifications: ln } = await plugin()
  const { notifications } = await ln.getPending()
  if (notifications.length) await ln.cancel({ notifications: notifications.map(({ id }) => ({ id })) })
}

/** Replace the phone's scheduled reminders with the plan from current data. */
export function syncReminders(): Promise<void> {
  return enqueue(runSync)
}

async function runSync(): Promise<void> {
  if (!isNativeApp() || !remindersEnabled()) return
  const { LocalNotifications: ln } = await plugin()
  if ((await ln.checkPermissions()).display !== 'granted') return
  await sendSavedActions()
  const now = Date.now()
  let input
  try {
    const [meds, schedules, profile] = await Promise.all([listMeds(), listSchedules(), getProfile()])
    const tz = profile.time_zone
    const today = todayIn(tz, now)
    const from = localDayRange(addDays(today, -1), tz).from
    const to = localDayRange(addDays(today, DAYS), tz).to
    const sent = sentActions()
    const doses = await listDoses(from, to)
    // A sent tap is dropped only once the server itself answered after it (not the cache): the server's state counts, even an undo made on another device.
    if (fromServer(doses)) dropSentActions(sent)
    // Slow server: plan from the saved data now, and drop the taps when it does answer.
    else if (sent.length) void listDoses(from, to, { wait: true }).then((d) => fromServer(d) && dropSentActions(sent), () => {})
    input = { meds, schedules, doses, timeZone: tz, repeatMinutes: profile.snooze_minutes }
  } catch (e) {
    // Signed out, or no data yet: keep what is scheduled rather than wiping it.
    console.error('could not load data for reminders', e)
    return
  }
  const snoozes = liveSnoozes(now)
  const rung = liveRung(now)
  const plan = planReminders({ ...input, nowMs: now, days: DAYS, snoozes, rung })
  // A reminder already showing goes away once its dose is marked or snoozed (it rings again later).
  // Android lists a shown reminder without its `extra`, so its dose is found by group (MT-147).
  const byGroup = new Map(input.doses.map((d) => [`dose-${reminderId(d.medication_id, d.scheduled_for)}`, d]))
  const { notifications: shown } = await ln.getDeliveredNotifications()
  const done = shown.filter((n) => {
    const { medId, scheduledFor } = (n.extra ?? {}) as { medId?: string; scheduledFor?: string }
    if (!(medId && scheduledFor) && !n.group?.startsWith('dose-')) return false
    const row =
      medId && scheduledFor
        ? input.doses.find((d) => d.medication_id === medId && sameTime(d.scheduled_for, scheduledFor))
        : byGroup.get(n.group!)
    return (row && row.status !== 'pending') || plan.some((r) => r.id === n.id)
  })
  if (done.length) await ln.removeDeliveredNotifications({ notifications: done })
  const ring = await ringCheck(now)
  if (!remindersEnabled()) return // turned off or signed out while the data loaded
  // Schedule first (same id replaces), then cancel the rest: a failed schedule keeps the old plan.
  const { notifications: before } = await ln.getPending()
  if (plan.length) {
    await ln.schedule({
      notifications: plan.map((r) => ({
        id: r.id,
        title: r.title,
        body: r.body,
        channelId: CHANNEL,
        actionTypeId: ACTION_TYPE,
        autoCancel: true,
        // One per dose: when a repeat fires, the patched plugin clears the shown one in its group.
        group: `dose-${reminderId(r.medId, r.scheduledFor)}`,
        extra: { medId: r.medId, scheduledFor: r.scheduledFor, snoozeMinutes: input.repeatMinutes, ...(ring && { check: ring.check, ...(ring.act && { act: ring.act }) }) },
        schedule: { at: new Date(r.at), allowWhileIdle: true },
      })),
    })
  }
  for (const r of plan) if (r.repeat === 0) rung[r.id] = r.at
  write(RUNG_KEY, rung)
  const keep = new Set(plan.map((r) => r.id))
  const stale = before.filter((n) => !keep.has(n.id))
  if (stale.length) await ln.cancel({ notifications: stale.map(({ id }) => ({ id })) })
}

let resyncTimer: ReturnType<typeof setTimeout> | undefined
/** Re-plan shortly; bursts of changes collapse into one run. */
export const resyncSoon = (): void => {
  clearTimeout(resyncTimer)
  resyncTimer = setTimeout(() => void syncReminders().catch((e: unknown) => console.error('reminder sync failed', e)), 1500)
}
