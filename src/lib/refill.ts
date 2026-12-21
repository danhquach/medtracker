// The refill math lives in supabase/functions/_shared because the Deno-deployed reminder run imports
// it too, so it cannot move. This is the one place the app reaches into that folder.
export { avgDosesPerDay, daysLeft, refillState } from '../../supabase/functions/_shared/refill'
export type { MedLike, ScheduleLike } from '../../supabase/functions/_shared/refill'
