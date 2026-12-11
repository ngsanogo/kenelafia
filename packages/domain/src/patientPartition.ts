/**
 * Identity ↔ clinical partition of a Patient record (privacy-by-design).
 *
 * Identifying attributes live under a dedicated server keyring and, on the server, in the
 * `identity.patient_identity` vault. Clinical attributes on the Patient stub (blood group, history
 * summaries, UUID links) stay under the clinical payload keyring. Join key is always the opaque
 * patient UUID — never a dossier number or national identifier.
 *
 * Inspired by CNIL health-data warehouse controls applied to the care DPI; jurisdiction-neutral
 * product engineering, not a filing claim.
 */

import { SYNC_META_KEYS } from './syncMeta'

/** Fields that identify a person or locate their home / coverage — identity vault. */
export const PATIENT_IDENTITY_FIELDS = [
  'readableId',
  'family',
  'given',
  'gender',
  'birthDate',
  'birthDatePrecision',
  'birthDateEstimated',
  'birthDateRaw',
  'estimatedAgeYears',
  'village',
  'commune',
  'phone',
  'email',
  'address',
  'city',
  'region',
  'nationality',
  'maritalStatus',
  'occupation',
  'identifiers',
  'emergencyContactName',
  'emergencyContactPhone',
  'trustedPersonName',
  'trustedPersonPhone',
  'coverage',
  'adminNotes',
  'provisionalIdentity',
  'housing',
  // Derived search indexes rebuilt from identity — must not linger on the clinical half.
  'familyNormalized',
  'givenNormalized',
  'familyPhonetic',
  'phoneticTokens',
  'phoneDigits',
  'birthYear',
] as const

/**
 * Clinical / lifecycle fields that may remain on the Patient stub under the clinical keyring.
 * UUID links are opaque; summaries are clinical content the front desk must not see.
 */
export const PATIENT_CLINICAL_STUB_FIELDS = [
  'bloodGroup',
  'rhesus',
  'allergiesSummary',
  'medicalHistorySummary',
  'advanceDirectivesSummary',
  'deceasedBoolean',
  'deceasedDateTime',
  'active',
  'motherId',
  'householdId',
  'householdHead',
  'mergedInto',
] as const

const IDENTITY_SET = new Set<string>(PATIENT_IDENTITY_FIELDS)
const CLINICAL_STUB_SET = new Set<string>(PATIENT_CLINICAL_STUB_FIELDS)
const SYNC_META_SET = new Set<string>(SYNC_META_KEYS)

/** Lifecycle flags the front desk needs without clinical:read. */
const DESK_LIFECYCLE_FIELDS = new Set(['active', 'deceasedBoolean', 'deceasedDateTime', 'mergedInto'])

export interface PatientPartition {
  /** Sync meta + clinical stub — stored under the clinical payload keyring. */
  clinical: Record<string, unknown>
  /** Identifying attributes — stored under the identity keyring. Empty when none present. */
  identity: Record<string, unknown>
}

/**
 * Split a full Patient wire/store payload into clinical and identity halves.
 * Unknown keys stay on the clinical half (fail-safe for forward-compatible fields that are not
 * identifying by default — a later ADR can move them).
 */
export function splitPatientPayload(payload: Record<string, unknown>): PatientPartition {
  const clinical: Record<string, unknown> = {}
  const identity: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined) continue
    if (IDENTITY_SET.has(key)) identity[key] = value
    else clinical[key] = value
  }
  return { clinical, identity }
}

/** Merge identity vault into a clinical stub. Identity wins on overlapping keys. */
export function mergePatientPayload(
  clinical: Record<string, unknown>,
  identity: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!identity || Object.keys(identity).length === 0) return { ...clinical }
  return { ...clinical, ...identity }
}

export interface PatientAccessProjection {
  /** May see identifying attributes. */
  identity: boolean
  /** May see clinical stub fields on the Patient (allergies summary, blood group, …). */
  clinical: boolean
}

/**
 * Project a full (or partial) Patient for a caller's access profile.
 *
 * - identity only (front desk): names, contacts, dossier number — no clinical summaries.
 * - clinical only (technical support): blood group / history / UUID links — no names.
 * - both: full record.
 * - neither: sync meta + opaque id only (should not happen for a permitted pull).
 *
 * Partial access NEVER keeps `enc`. The workstation DEK envelope seals the whole domain record;
 * shipping it after projection would let `hydrate` restore every stripped field. Without `enc`,
 * {@link stripSealedCleartext} leaves the projected cleartext as the record.
 */
export function projectPatientForAccess(
  payload: Record<string, unknown>,
  access: PatientAccessProjection,
): Record<string, unknown> {
  if (access.identity && access.clinical) return { ...payload }

  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined) continue
    // Partial profiles must not carry the workstation seal — see docstring.
    if (key === 'enc') continue
    if (SYNC_META_SET.has(key)) {
      out[key] = value
      continue
    }
    if (IDENTITY_SET.has(key)) {
      if (access.identity) out[key] = value
      continue
    }
    if (CLINICAL_STUB_SET.has(key)) {
      if (access.clinical || DESK_LIFECYCLE_FIELDS.has(key)) out[key] = value
      continue
    }
    if (access.clinical) out[key] = value
  }
  return out
}
