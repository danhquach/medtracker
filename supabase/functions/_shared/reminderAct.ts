// A Taken/Snooze tap sent from the phone's reminder without opening the app (MT-176), with all I/O
// injected (dependency-free, unit-tested). Never creates a dose row: no row means the app saves it later.
import { verifyActToken } from './actionToken.ts'

// Same list as SNOOZE_MINUTES in src/data/doses.ts and the snooze_dose function: keep them in step.
export const SNOOZE_MINUTES = [5, 10, 15, 30, 60]
// Same bounds as the phone's reminders: recent past, and not further ahead than a reminder can ring.
const PAST_MS = 48 * 3_600_000
const AHEAD_MS = 5 * 60_000
const CLAMP_MS = 7 * 86_400_000 // as clamp_client_time

export type ActRequest = { token: string; medId: string; scheduledFor: string; action: 'taken' | 'snooze'; actedAt: number; snoozeMinutes: number }

export type ActDeps = {
  key: string
  now: number
  findDose(medId: string, userId: string, scheduledFor: string): Promise<{ id: string } | null>
  /** set_dose_status(…, 'taken', actedAt): true when it returned the dose. A dose already taken is left as it is. */
  markTaken(doseId: string, actedAt: string): Promise<boolean>
  /** Sets snoozed_until only on a pending dose of this user: false when there was none. */
  snooze(doseId: string, userId: string, until: string): Promise<boolean>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The request, or null when it is malformed. */
export function parseActRequest(body: unknown): ActRequest | null {
  const b = (body ?? {}) as Record<string, unknown>
  const { token, medId, scheduledFor, action, actedAt } = b
  const snoozeMinutes = b.snoozeMinutes ?? 10
  if (typeof token !== 'string' || !token || typeof medId !== 'string' || !UUID.test(medId)) return null
  if (typeof scheduledFor !== 'string' || Number.isNaN(Date.parse(scheduledFor))) return null
  if (action !== 'taken' && action !== 'snooze') return null
  if (typeof actedAt !== 'number' || Number.isNaN(new Date(actedAt).getTime())) return null
  if (typeof snoozeMinutes !== 'number' || !SNOOZE_MINUTES.includes(snoozeMinutes)) return null
  return { token, medId, scheduledFor, action, actedAt, snoozeMinutes }
}

export async function reminderAct(body: unknown, d: ActDeps): Promise<{ status: number; body: unknown }> {
  const req = parseActRequest(body)
  if (!req) return { status: 400, body: { error: 'bad request' } }
  const claims = await verifyActToken(req.token, d.key, d.now)
  if (!claims) return { status: 401, body: { error: 'invalid token' } }
  const at = Date.parse(req.scheduledFor)
  if (at < d.now - PAST_MS || at > d.now + AHEAD_MS) return { status: 400, body: { error: 'out of range' } }
  try {
    const dose = await d.findDose(req.medId, claims.userId, new Date(at).toISOString())
    if (!dose) return { status: 404, body: { error: 'not found' } }
    if (req.action === 'taken') {
      // The time of the tap, not of the call (MT-159); the database clamps it.
      if (!(await d.markTaken(dose.id, new Date(req.actedAt).toISOString()))) return { status: 404, body: { error: 'not found' } }
      return { status: 200, body: { status: 'taken' } }
    }
    // A fixed end, so sending it again can't push it later.
    const tap = Math.min(Math.max(req.actedAt, d.now - CLAMP_MS), d.now)
    const until = new Date(tap + req.snoozeMinutes * 60_000).toISOString()
    if (!(await d.snooze(dose.id, claims.userId, until))) return { status: 409, body: { error: 'dose is not pending' } }
    return { status: 200, body: { status: 'snooze' } } // the phone compares this with the button's id
  } catch {
    return { status: 500, body: { error: 'update failed' } }
  }
}
