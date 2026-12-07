import { createClient } from 'npm:@supabase/supabase-js@2.118.0'
import { reminderAct } from '../_shared/reminderAct.ts'

// A Taken/Snooze tap from the phone's reminder, sent without opening the app (MT-176).
// Called by the Android receiver with { token, medId, scheduledFor, action, actedAt, snoozeMinutes };
// no signed-in user, the act token is the credential.
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-max-age': '86400',
}

const MAX_BODY = 4096
const reply = (status: number, body: unknown) => Response.json(body, { status, headers: cors })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (req.method !== 'POST') return reply(405, { error: 'method not allowed' })

  const raw = await req.text()
  if (raw.length > MAX_BODY) return reply(400, { error: 'bad request' })
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return reply(400, { error: 'bad request' })
  }

  const key = Deno.env.get('ACTION_TOKEN_KEY')
  const url = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!key || !url || !serviceKey) return reply(500, { error: 'server misconfigured' })

  // Service role bypasses RLS: every query below is scoped to the token's user.
  const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const r = await reminderAct(body, {
    key,
    now: Date.now(),
    async findDose(medId, userId, scheduledFor) {
      const { data, error } = await db
        .from('dose_events')
        .select('id')
        .eq('medication_id', medId)
        .eq('user_id', userId)
        .eq('scheduled_for', scheduledFor)
        .maybeSingle()
      if (error) throw error
      return data
    },
    async markTaken(doseId, actedAt) {
      const { data, error } = await db.rpc('set_dose_status', { p_dose: doseId, p_status: 'taken', p_acted_at: actedAt })
      if (error) throw error
      return !!data?.id
    },
    async snooze(doseId, userId, until) {
      const { data, error } = await db
        .from('dose_events')
        .update({ snoozed_until: until })
        .eq('id', doseId)
        .eq('user_id', userId)
        .eq('status', 'pending')
        .select('id')
      if (error) throw error
      return data.length > 0
    },
  })
  return reply(r.status, r.body)
})
