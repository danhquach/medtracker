// Notification button taps: the listener path (app running) and the taps the patched plugin kept
// while the app was closed.
import { plugin, REMINDER_ACTED } from './reminderState'
import { keepAction, type Tap } from './reminderActions'
import { syncReminders } from './reminderSync'

/** A tap is kept on the phone first (in the queue, so no sync overwrites it), then sent by the sync. */
export function onAction(a: Tap): Promise<void> {
  return afterKept(keepAction(a))
}

const afterKept = (kept: Promise<void>): Promise<void> =>
  kept
    .then(() => window.dispatchEvent(new Event(REMINDER_ACTED))) // shown now, not after the sync's network calls (MT-150)
    .then(syncReminders)
    .catch((e: unknown) => console.error('reminder action failed', e))
    .finally(() => window.dispatchEvent(new Event(REMINDER_ACTED)))

// Added by the patched plugin (MT-145): Taken/Snooze run without opening the app and the phone
// keeps each tap until the app has saved it. An APK from before that has neither.
type ActionKeeper = {
  reminderActions(): Promise<{ actions: (Tap & { actedAt: number })[] }>
  forgetReminderActions(o: { upTo: number }): Promise<void>
}

let taking: Promise<void> = Promise.resolve()

/** Handles the taps the phone kept while the app was closed or in the background, one take at a time. */
export function takeKeptActions(): Promise<void> {
  taking = taking.then(takeOnce, takeOnce)
  return taking
}

async function takeOnce(): Promise<void> {
  const ln = (await plugin()).LocalNotifications as unknown as ActionKeeper
  let actions
  try {
    ;({ actions } = await ln.reminderActions())
  } catch {
    return // an older APK: its buttons open the app and come through the listener
  }
  if (!actions.length) return
  const kept = actions.map(keepAction)
  for (const k of kept) void afterKept(k)
  await Promise.all(kept)
  // Only once saved here: a tap the app dies before saving is still on the phone next start.
  await ln.forgetReminderActions({ upTo: Math.max(...actions.map((a) => a.actedAt)) }).catch(() => {})
}
