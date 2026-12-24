// Taken/Snooze taps kept on the phone: saving them, sending them to the server, and showing them
// on screens before they are sent.
import type { ActionPerformed } from '@capacitor/local-notifications'
import type { DoseEvent } from '../lib/types'
import { listDoses, setDoseStatus, snoozeDose, SNOOZE_MINUTES } from '../data/doses'
import { sameTime } from '../data/offline/ops'
import { getProfile } from '../data/profile'
import { reminderId } from './plan'
import { ACTIONS_KEY, SNOOZES_KEY, enqueue, liveSnoozes, read, write } from './reminderState'

async function findDose(medId: string, scheduledFor: string) {
  const at = Date.parse(scheduledFor)
  const rows = await listDoses(new Date(at).toISOString(), new Date(at + 1).toISOString())
  return rows.find((d) => d.medication_id === medId && sameTime(d.scheduled_for, scheduledFor)) ?? null
}

// sent (MT-176): the phone already told the server, which confirmed; kept only until fresh data shows it.
type SavedAction = { action: 'taken' | 'snooze'; medId: string; scheduledFor: string; minutes: (typeof SNOOZE_MINUTES)[number]; at: number; sent?: true }
// Long enough for a phone whose app isn't opened for days: a Taken dropped unsent reads as Missed.
const ACTION_TTL_MS = 30 * 86_400_000

/**
 * Sends Taken/Snooze taps kept on the phone. One that can't be sent yet (offline, the app just
 * started, no dose row yet, not saved by the server) stays for the next sync; a snooze that
 * already ended is dropped.
 */
export async function sendSavedActions(): Promise<void> {
  const now = Date.now()
  const left: SavedAction[] = []
  for (const a of read<SavedAction[]>(ACTIONS_KEY, [])) {
    if (now - a.at > ACTION_TTL_MS || (a.action === 'snooze' && now > a.at + a.minutes * 60_000)) continue
    // Sent by the phone (MT-176): nothing to send, kept until fresh server data is in (dropSentActions).
    if (a.sent) {
      left.push(a)
      continue
    }
    try {
      const dose = await findDose(a.medId, a.scheduledFor)
      if (!dose) left.push(a)
      else if (a.action === 'taken') {
        // When tapped, not when sent (MT-159). Null: not saved (the dose changed), so try again.
        if (!(await setDoseStatus(dose.id, 'taken', new Date(a.at).toISOString()))) left.push(a)
      } else if (dose.status === 'pending') await snoozeDose(dose.id, a.minutes)
    } catch (e) {
      console.error('could not send reminder action', e)
      left.push(a)
    }
  }
  write(ACTIONS_KEY, left.length ? left : null)
}

/** The taps the phone has already sent, to be dropped once server data loaded after this is in. */
export const sentActions = (): SavedAction[] => read<SavedAction[]>(ACTIONS_KEY, []).filter((a) => a.sent)

/** Fresh server data is in: these sent taps show there now, so they are no longer kept. */
export function dropSentActions(sent: SavedAction[]): void {
  const left = read<SavedAction[]>(ACTIONS_KEY, []).filter((a) => !a.sent || !sent.some((s) => s.at === a.at && s.medId === a.medId))
  write(ACTIONS_KEY, left.length ? left : null)
}

/** Doses as they are once the taps kept on this phone but not sent yet land, so screens show them now (MT-150). */
export function withKeptTaps(doses: DoseEvent[]): DoseEvent[] {
  const taps = read<SavedAction[]>(ACTIONS_KEY, [])
  if (!taps.length) return doses
  return doses.map((d) => {
    const a = taps.findLast((t) => t.medId === d.medication_id && sameTime(t.scheduledFor, d.scheduled_for))
    if (!a || d.status !== 'pending') return d
    return a.action === 'taken'
      ? { ...d, status: 'taken', acted_at: new Date(a.at).toISOString(), snoozed_until: null }
      : { ...d, snoozed_until: new Date(a.at + a.minutes * 60_000).toISOString() }
  })
}

// sent: the phone's own call to the server was confirmed (MT-176).
export type Tap = ActionPerformed & { actedAt?: number; sent?: boolean }

/** Saves a tap for the sync. `actedAt` is when the phone took a tap the app wasn't running for (MT-145). */
export function keepAction({ actionId, notification, actedAt, sent }: Tap): Promise<void> {
  const { medId, scheduledFor } = (notification.extra ?? {}) as { medId?: unknown; scheduledFor?: unknown }
  // Only a well-formed dose reference is kept: anything else could never be sent and would sit in storage for weeks.
  if (typeof medId !== 'string' || typeof scheduledFor !== 'string' || !medId || !Number.isFinite(Date.parse(scheduledFor))) return Promise.resolve()
  if (actionId !== 'taken' && actionId !== 'snooze') return Promise.resolve()
  return enqueue(async () => {
    const now = actedAt ?? Date.now()
    const snoozes = liveSnoozes(now)
    const id = reminderId(medId, scheduledFor) // the dose's, also when tapped on one of its repeats
    let minutes: (typeof SNOOZE_MINUTES)[number] = 10
    if (actionId === 'snooze') {
      minutes = await getProfile().then((p) => p.snooze_minutes, () => minutes) // offline, nothing cached: default
      snoozes[id] = now + minutes * 60_000 // rings again even if the server can't be told
    } else delete snoozes[id]
    write(SNOOZES_KEY, snoozes)
    const saved = read<SavedAction[]>(ACTIONS_KEY, [])
    // Already saved: the phone gave it again because forgetting it failed.
    if (actedAt !== undefined && saved.some((s) => s.at === actedAt && s.medId === medId && s.action === actionId)) return
    write(ACTIONS_KEY, [...saved, { action: actionId, medId, scheduledFor, minutes, at: now, ...(sent && { sent: true as const }) }])
  })
}
