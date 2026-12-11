/**
 * In-memory hand-off from `/pro/compte` to the clinical shell (two React trees, one page).
 * Carries the password that will seal the local DB — never storage; a reload loses it.
 * `take` clears on first read so a stale note cannot replay.
 */

export interface EntryIntent {
  siteId: string
  siteName: string
  /** The account's login — shown on the sign-in screen when the local password differs. */
  accountLogin: string
  password: string
}

let pending: EntryIntent | null = null

export function setPendingEntry(intent: EntryIntent): void {
  pending = intent
}

export function peekPendingEntry(): EntryIntent | null {
  return pending
}

export function takePendingEntry(): EntryIntent | null {
  const taken = pending
  pending = null
  return taken
}
