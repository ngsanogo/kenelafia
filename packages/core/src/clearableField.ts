/**
 * Optional sealed-field save values that can CLEAR, not only set. `undefined` is dropped by
 * `Repository.stripProtected`, so empty→`undefined` would leave the old value. Emit a clear only
 * on set→empty so field-LWW HLCs are not bumped when nothing changed.
 */

export function clearableText(next: string, previous: string | undefined): string | undefined {
  const trimmed = next.trim()
  if (trimmed !== '') return trimmed
  return previous != null && previous !== '' ? '' : undefined
}

/** Closed choice with an empty sentinel (e.g. `'unknown'`). */
export function clearableChoice<T extends string>(
  next: T,
  empty: T,
  previous: T | undefined,
): T | undefined {
  if (next !== empty) return next
  return previous != null && previous !== empty ? empty : undefined
}

export function clearableList<T>(
  next: readonly T[],
  previous: readonly T[] | undefined,
): T[] | undefined {
  if (next.length > 0) return [...next]
  return previous != null && previous.length > 0 ? [] : undefined
}
