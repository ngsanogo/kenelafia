import {
  dedupeIdentifiers,
  normalizeValue,
  validateIdentifier,
  type IdentifierProblem,
  type IdentifierSystem,
  type PatientIdentifier,
} from '@/core/identifier'
import { S } from '@/i18n'

/**
 * Label of each system, for the editor and the record view. One table, because two would drift and
 * the same identifier would be called two different things on two screens. Total over
 * `IdentifierSystem`: a new system does not compile until it has a wording.
 */
export const IDENTIFIER_LABEL: Record<IdentifierSystem, string> = {
  nina: S.patient.identifierNina,
  cni: S.patient.identifierCni,
  insurance: S.patient.identifierInsurance,
  program: S.patient.identifierProgram,
  record: S.patient.identifierRecord,
}

/**
 * Wording for each refusal. A total record over `IdentifierProblem`: a problem added to the domain
 * does not compile until it has a message, rather than reaching an operator as `undefined`.
 *
 * The messages name the shape, not just the failure. Someone refused at a reception desk has to know
 * what to correct — "invalid identifier" tells them only that the software disagrees.
 */
const PROBLEM_MESSAGE: Record<IdentifierProblem, string> = {
  'unknown-system': S.validation.identifierBlank,
  blank: S.validation.identifierBlank,
  'too-long': S.validation.identifierTooLong,
  'illegal-character': S.validation.identifierIllegalCharacter,
  'nina-shape': S.validation.identifierNinaShape,
}

export type IdentifiersResult = { ok: true; value: PatientIdentifier[] } | { ok: false; error: string }

/**
 * Validates the form's identifier rows and returns the list to store.
 *
 * Rows whose value is EMPTY are dropped rather than refused: the editor lets an operator add a row
 * before typing in it, and an accidental "+" must not block the save of a whole patient record.
 * Something actually typed is a different matter — including a value made only of punctuation, which
 * carries no identity and IS refused.
 *
 * Duplicates are collapsed, not rejected: the same number entered twice is a slip, not a decision to
 * arbitrate, and `dedupeIdentifiers` keeps the first spelling.
 */
export function validateIdentifiers(rows: readonly PatientIdentifier[]): IdentifiersResult {
  const out: PatientIdentifier[] = []
  for (const row of rows) {
    if (normalizeValue(row.value) === '') continue
    const checked = validateIdentifier(row.system, row.value)
    if (!checked.ok) return { ok: false, error: PROBLEM_MESSAGE[checked.problem] }
    out.push(checked.identifier)
  }
  return { ok: true, value: dedupeIdentifiers(out) }
}
