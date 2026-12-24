// Talking to Supabase: send one queued op, and pull the server's data back into the cache.
import { supabase } from '../../lib/supabase'
import { applyLocal, toRpc, type Op } from './ops'
import type { Cache, Store } from './store'
import { STALE_DOSE_CODE, type ErrorLike } from './syncErrors'

/** The error with the HTTP status attached (PostgREST errors don't carry it). */
const withStatus = (error: object, status: number) => Object.assign(new Error((error as ErrorLike).message), error, { status })

export async function send(op: Op): Promise<void> {
  const call = toRpc(op)
  if ('table' in call) {
    const { error, status } = await supabase.from(call.table).delete().eq('id', call.deleteId)
    if (error) throw withStatus(error, status)
    return
  }
  const { data, error, status } = await supabase.rpc(call.name, call.args)
  if (error) throw withStatus(error, status)
  if (op.kind === 'doseStatus' && !(data as { id?: string } | null)?.id) {
    throw Object.assign(new Error('That dose is no longer scheduled, so it was not saved.'), { code: STALE_DOSE_CODE })
  }
}

/**
 * Replace the cache with the server's data after changes landed (server-side effects win). Changes still
 * waiting, including any made while this loaded, aren't on the server yet, so they are applied on top.
 */
export async function refresh(store: Store, userId: string): Promise<void> {
  const nowMs = Date.now()
  // A fixed recent window (what Today and its week strip show), not all cached history: keeps online writes cheap.
  const from = new Date(nowMs - 2 * 86_400_000).toISOString()
  const to = new Date(nowMs + 3 * 86_400_000).toISOString()
  const [meds, schedules, profile, doses] = await Promise.all([
    supabase.from('medications').select('*').order('name'),
    supabase.from('schedules').select('*'),
    supabase.from('profiles').select('*').eq('user_id', userId).single(),
    supabase.from('dose_events').select('*').gte('scheduled_for', from).lt('scheduled_for', to).order('scheduled_for'),
  ])
  for (const r of [meds, schedules, profile, doses]) if (r.error) throw r.error
  await store.updateCache((cache, pending) => {
    const outside = cache.doses.filter((d) => d.scheduled_for < from || d.scheduled_for >= to)
    const fresh: Cache = {
      meds: meds.data as Cache['meds'],
      schedules: schedules.data as Cache['schedules'],
      profile: profile.data as Cache['profile'],
      doses: [...outside, ...(doses.data as Cache['doses'])].sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for)),
    }
    return pending.reduce((c, op) => applyLocal(c, op, nowMs), fresh)
  })
}
