/**
 * Patient display RULES — pure derivations from the record (name assembly, banner flags).
 * Label RESOLUTION (gender, marital status, rhesus, the provisional-identity placeholder, age text…)
 * is presentation and lives in the web app (`apps/web/src/ui/patient/patientLabels.ts`):
 * this package carries no i18n dependency.
 */
import type { Patient } from './entities'

/**
 * Bare name assembly (`family` then `given`, single-spaced, trimmed). Returns '' when the record
 * carries no name — the CALLER decides what a blank means: the web `patientLabels.formatPatientName`
 * wrapper shows the "non identifié" placeholder when the record is FLAGGED as a provisional
 * identity (§7.1), while a raw (un-hydrated) sealed row — which also has no family/given — must keep
 * reading as '' because its identity IS declared, just not decrypted in this context (see
 * slotConflicts).
 */
export function formatPatientName(p: Pick<Patient, 'family' | 'given'>): string {
  const given = Array.isArray(p.given) ? p.given.join(' ') : ''
  return `${p.family ?? ''} ${given}`.trim()
}

/**
 * Patient banner flag. Order = display priority (provisional identity, deceased, inactive,
 * pregnancy, allergy, coverage).
 */
export type PatientFlag =
  'provisional-identity' | 'deceased' | 'inactive' | 'pregnancy' | 'allergy' | 'coverage'

/**
 * Flags to display in the persistent patient header: ongoing pregnancy (computed separately, from
 * pregnancy records), reported allergy, health coverage. PURE function (testable); the component maps
 * each flag to its label and style. Coverage text (e.g. "AMO") is read directly from the patient by
 * the component. We do NOT flag "self-pay" (the default) — only a special scheme (AMO, mutual,
 * program, indigent…) deserves a badge.
 */
export function patientHeaderFlags(
  patient: Pick<
    Patient,
    'allergiesSummary' | 'coverage' | 'deceasedBoolean' | 'active' | 'provisionalIdentity'
  >,
  hasOngoingPregnancy: boolean,
  activeStructuredAllergyCount = 0,
): PatientFlag[] {
  const flags: PatientFlag[] = []
  // Provisional identity leads (§7.1): it qualifies the trustworthiness of every other
  // field on the record — the name may be absent, the demographics are unconfirmed.
  if (patient.provisionalIdentity) flags.push('provisional-identity')
  // Deceased next: it changes how every other line should be read (a follow-up is not chased).
  if (patient.deceasedBoolean) flags.push('deceased')
  // Administratively inactive: no longer a patient here — reminders skip them. Distinct from
  // deceased; `=== false` so an absent value (active by default) never raises the badge.
  if (patient.active === false) flags.push('inactive')
  if (hasOngoingPregnancy) flags.push('pregnancy')
  if (activeStructuredAllergyCount > 0 || patient.allergiesSummary?.trim()) flags.push('allergy')
  if (patient.coverage && patient.coverage.type !== 'self-pay') flags.push('coverage')
  return flags
}
