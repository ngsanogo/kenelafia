import type { Encounter, EncounterPerformer, EncounterRole } from './entities'

/**
 * Who performed the act, and attribution-shape invariants (no primary / two primaries / duplicates).
 * No access or clinical rule — shape only.
 */

/**
 * FHIR v3-ParticipationType code per role, with the code system's English display (not UI copy).
 */
export const ENCOUNTER_ROLE_FHIR: Record<EncounterRole, { code: string; display: string }> = {
  primary: { code: 'PPRF', display: 'primary performer' },
  assisting: { code: 'SPRF', display: 'secondary performer' },
  supervising: { code: 'ATND', display: 'attender' },
  clerk: { code: 'PART', display: 'participation' },
}

/** The responsible clinician's performer entry, if one is recorded. */
export function primaryPerformer(e: Pick<Encounter, 'performers'>): EncounterPerformer | undefined {
  return e.performers?.find((p) => p.role === 'primary')
}

/** `User.id` of the responsible clinician, if one is recorded. */
export function primaryPerformerId(e: Pick<Encounter, 'performers'>): string | undefined {
  return primaryPerformer(e)?.practitionerId
}

/** Sole primary performer = the acting clinician. */
export function defaultPerformers(actingUserId: string): EncounterPerformer[] {
  return [{ practitionerId: actingUserId, role: 'primary' }]
}

/** A data-entry problem in a performer list. Empty result = well-formed. */
export type PerformerProblem =
  | { kind: 'empty' }
  | { kind: 'no-primary' }
  | { kind: 'multiple-primary'; practitionerIds: string[] }
  | { kind: 'duplicate-practitioner'; practitionerId: string }

/**
 * Validates performers like `birthOrderProblems`: report every problem, never throw on the first.
 * Well-formed = non-empty, each provider once, exactly one `primary`.
 */
export function performerProblems(performers: readonly EncounterPerformer[]): PerformerProblem[] {
  const problems: PerformerProblem[] = []
  if (performers.length === 0) {
    problems.push({ kind: 'empty' })
    return problems
  }
  const primaries = performers.filter((p) => p.role === 'primary')
  if (primaries.length === 0) problems.push({ kind: 'no-primary' })
  if (primaries.length > 1) {
    problems.push({ kind: 'multiple-primary', practitionerIds: primaries.map((p) => p.practitionerId) })
  }
  const seen = new Set<string>()
  for (const p of performers) {
    if (seen.has(p.practitionerId)) {
      problems.push({ kind: 'duplicate-practitioner', practitionerId: p.practitionerId })
    }
    seen.add(p.practitionerId)
  }
  return problems
}
