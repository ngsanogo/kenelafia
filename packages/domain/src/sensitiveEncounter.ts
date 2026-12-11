/**
 * A visit marked sensitive (`Encounter.sensitive`) opens only with `clinical:read:sensitive`, or
 * under break-glass. System / derivation readers pass `mayReadSensitive: true` so pathway rules
 * still see every visit.
 */

/** Only an explicit `true` marks a visit: an absent or malformed flag reads as an ordinary visit. */
export function isSensitiveEncounter(encounter: { sensitive?: unknown }): boolean {
  return encounter.sensitive === true
}

/** The visits a viewer may open: all of them with the right, the ordinary ones without it. */
export function readableEncounters<T extends { sensitive?: unknown }>(
  rows: readonly T[],
  mayReadSensitive: boolean,
): T[] {
  if (mayReadSensitive) return [...rows]
  return rows.filter((row) => !isSensitiveEncounter(row))
}
