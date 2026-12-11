import { useEffect } from 'react'
import { useWorkspaceActivity } from './workspaceActivity'

/**
 * How a read still in flight fails when what it reads from ends under it: the database closes
 * (lock, shutdown, test teardown), or its session does. Signing out takes the rights back
 * (`ReadForbiddenError`), gives them to the next person, who may hold fewer (`ForbiddenError`), and
 * drops the key (`SealedRecordLockedError`).
 */
const ENDED_UNDER_THE_READ: ReadonlySet<string> = new Set([
  'DatabaseClosedError',
  'ReadForbiddenError',
  'ForbiddenError',
  'SealedRecordLockedError',
])

/**
 * Decide what a mount-load rejection means once the component's fate is known.
 *
 * A read that ended with its database or its session is benign once the screen it fed is gone:
 * reported, it would show the next person to sign in that "an unexpected error occurred". Anything
 * else stays loud: a rejection while still mounted, or any other error after unmount, is a real
 * failure — swallowing it here would reintroduce a silent `catch → null`.
 */
export function isBenignPostUnmountRejection(err: unknown, unmounted: boolean): boolean {
  return unmounted && err instanceof Error && ENDED_UNDER_THE_READ.has(err.name)
}

/**
 * Run an async load on mount and whenever its identity (or an extra signal) changes, with the
 * rejection disposition of {@link isBenignPostUnmountRejection}.
 *
 * `void load()` would discard the promise, turning the first rejection that races the end of the
 * database or of the session into an unhandled one; this hook filters only those benign cases and
 * rethrows everything else to `globalErrors.ts` (banner + telemetry).
 *
 * `signals` are extra values whose change must re-run the load even though `load` itself does not
 * read them (e.g. a sync snapshot timestamp saying "the world changed, re-read it").
 */
export function useLoadEffect(load: () => Promise<void>, signals: readonly unknown[] = []): void {
  // Nothing runs behind the inactivity lock, and the load runs again once the unlock has proven the
  // person to the server (`workspaceActivity.tsx`).
  const { locked, resumed } = useWorkspaceActivity()
  useEffect(() => {
    if (locked) return
    let unmounted = false
    load().catch((err: unknown) => {
      if (isBenignPostUnmountRejection(err, unmounted)) return
      // Rethrow into the global channel: this hook filters known benign cases, it is no catch-all.
      throw err
    })
    return () => {
      unmounted = true
    }
    // `signals` is spread by design: the rule cannot statically follow it, and each call site
    // names its own extra triggers next to its load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, locked, resumed, ...signals])
}
