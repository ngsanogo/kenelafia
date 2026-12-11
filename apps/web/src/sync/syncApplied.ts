/**
 * After pull applies peer changes, screens refetch via a namespaced window event (no detail — no PHI
 * on the signal). Dispatched from headless sync code; UI hooks subscribe like `DB_LIFECYCLE_EVENT`.
 */
export const SYNC_APPLIED_EVENT = 'kenelafia:sync-applied'

/** Dispatch the sync-applied signal. SSR-guarded, though the engine only runs in the browser. */
export function emitSyncApplied(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(SYNC_APPLIED_EVENT))
  }
}
