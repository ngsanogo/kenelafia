import { useMemo } from 'react'
import type { PatientSearch } from '@/repo/patientIndex'
import type { AppRuntime } from '@/app/runtime'

/**
 * The "find a patient, then act on them" lookup shared by the action forms that open on a search
 * box (labour, imaging, prescription, agenda booking, waiting list).
 *
 * Centralizes the two search constants (start at 2 characters, show at most 8 hits) so they cannot
 * drift between screens. The result is computed in `useMemo`, not stored via `setResults` in an
 * effect: the index is already decrypted in memory, so the search is synchronous, and deriving it
 * during render avoids an extra paint per keystroke — a real cost on the low-end devices this app
 * targets.
 *
 * `paused` reproduces the `if (selected) return` early exit the effects had: once a patient is
 * picked, every one of these forms hides the result list and shows the chosen patient instead, so
 * the search is not merely wasted work — it is work on a list nobody can see.
 */

/** Below this many characters, a search matches too much to be useful — show nothing. */
const MIN_QUERY_CHARS = 2

/** Hits shown in the inline picker. A longer list means scrolling instead of refining the query. */
const QUICK_SEARCH_LIMIT = 8

/**
 * @param rt      application runtime holding the decrypted patient index
 * @param query   raw input value; trimmed here so callers do not each have to
 * @param paused  true once a patient is selected — the result list is not rendered
 * @returns `null` while nothing is searched, which is not the same as nobody found
 */
export function usePatientQuickSearch(
  rt: AppRuntime,
  query: string,
  paused = false,
): PatientSearch | null {
  return useMemo(() => {
    const q = query.trim()
    if (paused || q.length < MIN_QUERY_CHARS) return null
    return rt.patientIndex.search(q, QUICK_SEARCH_LIMIT)
  }, [rt, query, paused])
}
