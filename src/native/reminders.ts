// Android app (Capacitor) dose reminders: scheduled on the phone as exact local notifications, so
// they fire on time offline and while idle. The web/PWA build never loads the plugin.
// This file is the public surface; the work lives in the reminder*.ts modules beside it.
import { subscribe } from '../data/offline/sync'
import { takeKeptActions, onAction } from './reminderTaps'
import { cancelAll, resyncSoon, syncReminders } from './reminderSync'
import {
  ACTION_TYPE, ACTIONS_KEY, CHANNEL, CHECK_KEY, ENABLED_KEY, RUNG_KEY, SNOOZES_KEY, enqueue, isNativeApp, plugin,
  remindersEnabled, write,
} from './reminderState'

export { isNativeApp, REMINDER_ACTED, remindersEnabled } from './reminderState'
export { withKeptTaps } from './reminderActions'
export { resyncSoon, syncReminders }

export async function nativeDeviceState(): Promise<'on' | 'off' | 'denied'> {
  const { display } = await (await plugin()).LocalNotifications.checkPermissions()
  if (display === 'denied') return 'denied'
  return display === 'granted' && remindersEnabled() ? 'on' : 'off'
}

/** Asks for permission (first time only); on success turns reminders on and schedules them. */
export async function enableReminders(): Promise<'ok' | 'denied'> {
  const { display } = await (await plugin()).LocalNotifications.requestPermissions()
  if (display !== 'granted') return 'denied'
  await setRemindersEnabled(true)
  return 'ok'
}

export async function setRemindersEnabled(on: boolean): Promise<void> {
  write(ENABLED_KEY, on || null)
  if (!on) write(RUNG_KEY, null) // cancelled before they rang: no repeats when turned back on
  // Queued, so a sync already loading data can't re-schedule after this cancel.
  await (on ? syncReminders() : enqueue(cancelAll))
}

/** Sign-out: nothing of this user's may fire or stay on screen on this phone afterwards. */
export async function forgetReminders(): Promise<void> {
  write(ENABLED_KEY, null) // a sync in flight checks this before it schedules
  const clear = async () => {
    write(SNOOZES_KEY, null)
    write(ACTIONS_KEY, null)
    write(RUNG_KEY, null)
    write(CHECK_KEY, null)
    await cancelAll()
    await (await plugin()).LocalNotifications.removeAllDeliveredNotifications()
  }
  await clear() // now, even if a sync is stuck on the network
  void enqueue(clear).catch((e: unknown) => console.error('could not clear reminders', e)) // and after it, which may write its state back
}

/** Once per app start: channel, Taken/Snooze buttons, and re-planning on open, resume and data changes. */
export async function startReminders(): Promise<void> {
  if (!isNativeApp()) return
  const { LocalNotifications: ln } = await plugin()
  await ln.createChannel({
    id: CHANNEL,
    name: 'Dose reminders',
    description: 'Time to take a medication',
    importance: 5,
    visibility: 1,
    sound: 'dose_reminder.wav',
    vibration: true,
  })
  await ln.registerActionTypes({
    types: [{ id: ACTION_TYPE, actions: [{ id: 'taken', title: 'Taken' }, { id: 'snooze', title: 'Snooze' }] }],
  })
  await ln.addListener('localNotificationActionPerformed', (a) => void onAction(a))
  await ln.addListener('reminderActionsWaiting' as 'localNotificationActionPerformed', () => void takeKeptActions())
  await takeKeptActions()
  // Off but alarms still set: after switching to the live-site APK, the old build's alarms stay
  // armed while this origin starts with reminders off. Clear them so turning on doesn't double up.
  if (!remindersEnabled()) await enqueue(cancelAll)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    void takeKeptActions() // in case the phone's nudge came while the page was asleep
    resyncSoon()
  })
  subscribe(resyncSoon) // local edits (meds, doses, snoozes) and reconnects
  resyncSoon()
}

export async function showTestReminder(): Promise<void> {
  await (await plugin()).LocalNotifications.schedule({
    notifications: [
      { id: 1, title: 'Test', body: 'Notifications are working on this device.', channelId: CHANNEL, schedule: { at: new Date(Date.now() + 1000) } },
    ],
  })
}
