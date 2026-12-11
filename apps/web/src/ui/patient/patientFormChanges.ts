/** The inputs a saved field is computed from, when they are not the one input of the same name. */
const INPUTS_OF: Readonly<Record<string, readonly string[]>> = {
  birthDate: ['birth'],
  birthDatePrecision: ['birth'],
  birthDateEstimated: ['birth'],
  birthDateRaw: ['birth'],
  estimatedAgeYears: ['birth'],
  deceasedBoolean: ['deceased'],
  // Cleared with the mark.
  deceasedDateTime: ['deceased', 'deceasedDate'],
  active: ['inactive'],
}

/**
 * The fields to save: those computed from an input the person changed since the form opened.
 *
 * Every saved field wins the merge over older edits, so saving an untouched one would undo a
 * colleague's correction that arrived meanwhile. Inputs are compared, not saved values: an untouched
 * input can compute something new (an estimated age counts from today, a legacy blood group shows as
 * unknown). A field with no known input is always saved, so that no edit is lost.
 */
export function onlyChanged<F extends object>(
  fields: F,
  opened: Readonly<Record<string, unknown>>,
  now: Readonly<Record<string, unknown>>,
): Partial<F> {
  const changed = (input: string) =>
    !(input in now) || JSON.stringify(now[input]) !== JSON.stringify(opened[input])
  return Object.fromEntries(
    Object.entries(fields).filter(([field]) => (INPUTS_OF[field] ?? [field]).some(changed)),
  ) as Partial<F>
}
