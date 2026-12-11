import { useCallback, useEffect, useRef, useState } from 'react'
import { S } from '@/i18n'
import { userFacingError } from '@/ui/common/errorMessage'
import { useWorkspaceActivity } from './workspaceActivity'

/** What a component renders from a local read. See {@link useLoadable} for the contract. */
export interface Loadable<T> {
  /** The last value read SUCCESSFULLY for the current source, or `null` before the first one. */
  data: T | null
  /** Set when the latest read failed; cleared only by a later successful read. */
  loadError: string | null
  /** Re-read the current source. Never rejects: a failure lands in `loadError`. */
  reload: () => Promise<void>
}

interface Settled<T> {
  /** The `load` this state was read from — the component's "source" (patient, encounter…). */
  source: () => Promise<unknown>
  data: T | null
  loadError: string | null
}

/**
 * The one place a component turns a local read into render state.
 *
 * Render contract (same one `QueueBody` holds for worklists): `loadError` set → an alert;
 * `data === null` → still loading → skeleton; `data` is `[]` → genuinely empty → the empty copy. A
 * failed read must never render as "no lab results": on a chart that is a false clinical statement.
 *
 * Three rules live here so a hand-rolled try/catch cannot drift on them:
 *   - Stale responses are dropped: only the latest read may settle state.
 *   - A new source resets in the same render (derived, not effect-set), so a patient A's rows never
 *     paint under patient B's name, not even for one frame.
 *   - An error clears only on a later success; a failure keeps the previous `data`, not `[]`.
 *
 * `load` must be memoised (its identity IS the source, as for {@link useLoadEffect}); `signals`
 * re-read the same source without resetting it. Errors are caught here, not rethrown to the global
 * banner, so the panel can say where the failure is; `useLoadEffect` stays for loads that manage
 * their own state.
 */
// `T` excludes `null` and `undefined` on purpose: `data === null` MEANS "not read yet", so a load that
// can legitimately return nothing must wrap it (`{ mother: undefined }`) — otherwise a settled "none"
// would render as a skeleton forever. The constraint makes that a compile error, not a code review.
export function useLoadable<T extends NonNullable<unknown>>(
  load: () => Promise<T>,
  opts: {
    signals?: readonly unknown[]
    fallbackMessage?: string
    /**
     * Turns a failure into the sentence shown, for a panel that can name WHICH failure it is (a 403
     * is not a network fault). Must be stable (module-level or memoised), like `load`. Defaults to
     * `userFacingError(err, fallbackMessage)`.
     */
    describeError?: (err: unknown) => string
  } = {},
): Loadable<T> {
  const { signals = [], fallbackMessage = S.common.listLoadFailed, describeError } = opts
  const [settled, setSettled] = useState<Settled<T>>(() => ({
    source: load,
    data: null,
    loadError: null,
  }))
  // Bumped by every read that starts AND by every effect cleanup (unmount, new source, new signal),
  // so a read may settle only while its number is still the latest.
  const latest = useRef(0)

  const reload = useCallback(async () => {
    const readId = ++latest.current
    try {
      const data = await load()
      if (readId !== latest.current) return
      setSettled({ source: load, data, loadError: null })
    } catch (err) {
      if (readId !== latest.current) return
      const loadError = describeError ? describeError(err) : userFacingError(err, fallbackMessage)
      // Keep what this source last read successfully; never carry another source's rows over.
      setSettled((prev) => ({ source: load, data: prev.source === load ? prev.data : null, loadError }))
    }
  }, [load, fallbackMessage, describeError])

  // Behind the inactivity lock nothing is read: the guard refuses the record there, and the read
  // happens when the lock lifts. Read again once the unlock has proven the person to the server
  // (`workspaceActivity.tsx`).
  const { locked, resumed } = useWorkspaceActivity()
  useEffect(() => {
    if (locked) return
    // The ref OBJECT, taken for the cleanup: it holds a read counter, not a DOM node, so the value it
    // has by the time the cleanup runs is exactly the one to bump.
    const reads = latest
    void reload()
    return () => {
      reads.current++
    }
    // `signals` is spread by design, as in `useLoadEffect`: each call site names its own triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, locked, resumed, ...signals])

  if (settled.source !== load) return { data: null, loadError: null, reload }
  return { data: settled.data, loadError: settled.loadError, reload }
}
