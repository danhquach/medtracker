// Offline sync: every write is an op that is applied to the local cache at once, queued in the
// outbox, and sent to Supabase in order when there is a connection. Reads fall back to the cache.
// Facade: the jobs live in sync*.ts modules (state in syncState.ts); import from here.
export type { SyncStatus } from './syncState'
export { STALE_DOSE_CODE, classify } from './syncErrors'
export { subscribe, getStatus } from './syncStatus'
export { flush } from './syncFlush'
export { serverChanged, submit } from './syncSubmit'
export { fromServer, readThrough, snapshot, pendingCount } from './syncRead'
export { dismissFailed, resetForSignOut, forgetOtherUsers, startSyncTriggers } from './syncLifecycle'
