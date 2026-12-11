/**
 * Ask the running sync engine for a cycle now, not at its next interval.
 *
 * For the few writes whose effect must reach the server at once rather than within the minute —
 * deactivating a member cuts their access on every workstation only once the tombstone lands. A
 * window event, so the screen that writes need not hold the engine: the engine of the signed-in
 * workspace listens while it runs, and with no engine running the request is simply lost, which is
 * the same as waiting for the next start.
 */
export const PROMPT_SYNC_EVENT = 'kenelafia:prompt-sync'

/** Short enough to feel immediate, long enough to coalesce a burst of requests into one cycle. */
export const PROMPT_SYNC_DELAY_MS = 500

export function requestPromptSync(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(PROMPT_SYNC_EVENT))
}
