// The ring-time check (MT-152) and act (MT-176) tokens a reminder carries so it can ask the server
// whether its dose still needs it, and send a Taken/Snooze tap itself.
import { supabase } from '../lib/supabase'
import { CHECK_KEY, CHECK_RENEW_MS, read, write } from './reminderState'

// actToken (MT-176): same life as the check token. Undefined: kept before it existed; null: the server answered without one.
type CheckToken = { token: string; exp: number; actToken?: string | null }
type RingCheck = { url: string; apikey: string; token: string }

/**
 * What a reminder sends as it rings to ask whether its dose still needs it, as it may have been
 * marked on another device since (MT-152). Null (signed out, offline with none kept, the mock
 * backend) sets reminders that ring without asking. `act`: what the buttons need to send a tap
 * themselves (MT-176); null without an act token, so the tap waits for the app as before.
 */
export async function ringCheck(now: number): Promise<{ check: RingCheck; act: RingCheck | null } | null> {
  let kept = read<CheckToken | null>(CHECK_KEY, null)
  if (!kept || kept.exp - now < CHECK_RENEW_MS || kept.actToken === undefined) {
    try {
      const { data, error } = await supabase.functions.invoke<CheckToken>('reminder-check', { body: {} })
      if (!error && data?.token) write(CHECK_KEY, (kept = { ...data, actToken: data.actToken ?? null }))
    } catch {
      // offline: the kept one, if any, still works until it runs out
    }
  }
  if (!kept || kept.exp <= now) return null
  const fn = (name: string, token: string): RingCheck => ({
    url: `${import.meta.env.VITE_SUPABASE_URL as string}/functions/v1/${name}`,
    apikey: import.meta.env.VITE_SUPABASE_ANON_KEY as string,
    token,
  })
  return { check: fn('reminder-check', kept.token), act: kept.actToken ? fn('reminder-act', kept.actToken) : null }
}
