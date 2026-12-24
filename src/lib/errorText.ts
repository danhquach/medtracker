import { isNetworkError } from '../data/offline/syncErrors'

export const NO_CONNECTION = "Couldn't connect. Check your connection and try again."

/** What to show for a failed action: its message, never the browser's own words for a lost connection. */
export const errorText = (e: unknown, fallback: string): string =>
  isNetworkError(e) ? NO_CONNECTION : e instanceof Error ? e.message : fallback
