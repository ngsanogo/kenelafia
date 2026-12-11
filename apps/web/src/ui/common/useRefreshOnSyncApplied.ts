import { useEffect, useRef } from 'react'
import { SYNC_APPLIED_EVENT } from '@/sync/syncApplied'

/**
 * Refetch when a sync pull applies peer changes. Pass a screen's existing `reload`. A ref holds
 * the latest callback so the listener subscribes ONCE and never churns on `reload`'s identity (the
 * agenda's `reload` is a fresh closure every render) while always calling the current one. The screen
 * keeps its initial `useEffect` load; this only adds "and again after each applied sync", so a peer's
 * new appointment or lab row appears within one sync cycle without a manual reload.
 *
 * Accepts a `void`- OR `Promise`-returning callback (most screens' `reload` is async); the returned
 * promise is deliberately floated — a refetch is best-effort and reports its own errors into the
 * screen's load state, exactly as the mount load does.
 */
export function useRefreshOnSyncApplied(onApplied: () => void | Promise<void>): void {
  const ref = useRef(onApplied)
  ref.current = onApplied
  useEffect(() => {
    const handler = (): void => {
      void ref.current()
    }
    window.addEventListener(SYNC_APPLIED_EVENT, handler)
    return () => window.removeEventListener(SYNC_APPLIED_EVENT, handler)
  }, [])
}
