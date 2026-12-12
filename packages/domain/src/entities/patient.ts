import type { SyncMeta } from '../syncMeta'
import type { PatientIdentifier } from '@kenelafia/core/identifier'

export type AdministrativeGender = 'female' | 'male' | 'other' | 'unknown'
export type BirthDatePrecision = 'day' | 'month' | 'year' | 'estimated-age'
export type MaritalStatus = 'single' | 'married' | 'divorced' | 'widowed' | 'unknown'
export type RhesusFactor = 'positive' | 'negative' | 'unknown'
/**
 * ABO blood group, coded. Kept SEPARATE from {@link RhesusFactor}: a full type like "O+" is
 * the pair (group O, rhesus positive), and conflating them in one free-text field is what made the
 * old `bloodGroup: string` unvalidatable and un-exportable. A/B/AB/O are self-labelling universal
 * codes; `unknown` is the "not determined" sentinel — a real stored value, exactly as it is on
 * {@link RhesusFactor}, so the field clears the same way (an emptied select writes `unknown`, which
 * the field-clear rule needs since `undefined` is a silent no-op on update).
 *
 * ⛔ §7: any TRANSFUSION-SAFETY logic on this field (compatibility, cross-match) is medical logic and
 * must be validated by a qualified health professional before it is relied upon. This type only
 * makes the datum coded and exportable; it asserts nothing about compatibility.
 */
export type AboGroup = 'A' | 'B' | 'AB' | 'O' | 'unknown'

/**
 * Dwelling attributes (§7.3) — the built environment of a household: where it is, what it is built
 * of, and whether water, electricity and sanitation reach it. Recorded because a home visit has to
 * find the house, and because the dwelling is part of what a community-health worker assesses for
 * a family. Values are technical/geography-neutral; their French labels live in the locale bundle.
 * Deliberately coarse categories, not a survey instrument: enough for community-health outreach and
 * household mapping, not epidemiological classification (which would need its own validated coding).
 */
export type WallMaterial = 'mud' | 'concrete' | 'brick' | 'wood' | 'metal' | 'other'
export type RoofType = 'thatch' | 'metal-sheet' | 'tile' | 'concrete' | 'other'
/** Access to a utility network: on the dwelling, shared nearby, none, or not recorded. */
export type UtilityAccess = 'onsite' | 'shared' | 'none' | 'unknown'

/**
 * The dwelling of a household — every field optional, none identifying a person (it describes a
 * place). Carried on the household HEAD's record (see `Patient.housing`); a household with no
 * dwelling recorded simply omits it.
 *
 * ⚠️ The GPS coordinates locate a patient's home: they are PHI and are sealed at rest like every
 * other field on the record (not a clearKey). Latitude/longitude are decimal degrees (WGS84);
 * altitude is metres.
 */
export interface HouseholdHousing {
  latitude?: number
  longitude?: number
  altitude?: number
  wallMaterial?: WallMaterial
  roofType?: RoofType
  waterAccess?: UtilityAccess
  electricityAccess?: UtilityAccess
  sanitationAccess?: UtilityAccess
}

/**
 * Health COVERAGE type on the patient record — it DRIVES billing.
 * - `self-pay`: direct payment (patient pays all) — implicit default.
 * - `amo`: Mandatory / national health insurance scheme (local agencies vary by deployment).
 * - `mutual`: mutual / supplementary health insurance.
 * - `program`: program waiver (ANC, EPI, nutrition…) → patient share = 0, act traced.
 * - `indigent`: social waiver (patient declared indigent).
 * - `other`: other insurance / coverage (specified in `payer`).
 */
export type CoverageType = 'self-pay' | 'amo' | 'mutual' | 'program' | 'indigent' | 'other'

/**
 * Patient structured COVERAGE — replaces legacy free-text fields `insuranceType`/`insuranceNumber`.
 * Captures structured DATA usable by billing; NO calculation here.
 * ⛔ `ratePercent` is DECLARATIVE data: copay / insurer share calculation touches insurance law and
 * requires legal review — NOT done here. Model aligned with FHIR `Coverage`.
 */
export interface PatientCoverage {
  type: CoverageType
  /** Managing agency / insurer (AMO: CANAM, INPS, CMSS; mutual: its name). */
  payer?: string
  /** Member / insured ID number (e.g. AMO number). */
  memberId?: string
  /** Insured category (e.g. "private employee", "retiree", "spouse"). */
  category?: string
  /** DECLARED coverage rate (0–100 %). ⛔ Declarative — not used for exact calculation. */
  ratePercent?: number
  /** Coverage ceiling, in smallest units of the facility's currency, if any. */
  ceilingXof?: number
  /** Third-party billing: insurer pays facility DIRECTLY (patient pays only the remainder). */
  directBilling?: boolean
  /** Rights validity start ('YYYY-MM-DD'). */
  validFrom?: string
  /** Rights validity end ('YYYY-MM-DD'). */
  validTo?: string
  /** Rights VERIFIED (online) — otherwise simply DECLARED offline (default, "to verify"). */
  verified?: boolean
  /** Free-text note (coverage details). */
  notes?: string
}

export interface Patient extends SyncMeta {
  kind: 'Patient'
  readableId: string // ex. "CSK-26A0042K"

  family: string
  given: string[]
  gender: AdministrativeGender

  // DOB often approximate: canonical derived date + preserved input intent
  birthDate: string // 'YYYY-MM-DD' — ALWAYS populated (age, sort, dedup)
  birthDatePrecision: BirthDatePrecision
  birthDateEstimated: boolean
  birthDateRaw?: string // "1990", "~28 ans"
  estimatedAgeYears?: number

  village?: string
  commune?: string
  phone?: string
  email?: string
  address?: string
  city?: string
  region?: string
  nationality?: string
  maritalStatus?: MaritalStatus
  occupation?: string
  /**
   * Identifiers issued by an outside authority — national number, CNI, insurer, programme, another facility's
   * record number. Each carries its system, so the FHIR projection can attribute it and an exact
   * search can find it.
   *
   * NOT indexed in Dexie, and that is not an oversight: an identifier is directly identifying, so it
   * lives inside `enc` like the rest of the record. Schema v16 removed the nominative
   * patient indexes for exactly this reason — a sealed field indexes to nothing. Lookup runs on the
   * in-memory index, over hydrated records, like name and phone search already do.
   */
  identifiers?: PatientIdentifier[]
  emergencyContactName?: string
  emergencyContactPhone?: string
  /**
   * Person the patient named to be consulted about care wishes — distinct from the emergency
   * contact (who is called first in a crisis). Optional; sealed with identity.
   */
  trustedPersonName?: string
  trustedPersonPhone?: string
  /**
   * Short note that advance care wishes exist: a summary, or where the document is kept.
   * When non-empty, the chart summary shows an alert. Not a clinical decision.
   */
  advanceDirectivesSummary?: string
  /** Structured health coverage — drives billing. */
  coverage?: PatientCoverage
  bloodGroup?: AboGroup
  rhesus?: RhesusFactor
  /** Free-text summary — history and allergies (clinical detail in encounters). */
  allergiesSummary?: string
  medicalHistorySummary?: string
  adminNotes?: string

  /**
   * Death status (FHIR `Patient.deceased[x]`). A deceased patient drops out of the active-patient
   * list and out of appointment reminders — you do not chase a follow-up with someone who has died —
   * but the record is NEVER deleted: it stays findable by explicit search, and the mark is
   * REVERSIBLE (data-entry error) through the same edit path, journalled like any field. Sealed at
   * rest with the rest of the record; distinct from the soft-delete tombstone (`deletedAt`) and from
   * merge (`mergedInto`), which are record-lifecycle, not a clinical fact about the person.
   *
   * `deceasedBoolean` false is a meaningful, explicit "known alive" (it is how the mark is reversed),
   * not the same as absent. `deceasedDateTime` is optional — the date is often unknown.
   */
  deceasedBoolean?: boolean
  deceasedDateTime?: string // 'YYYY-MM-DD' — date of death when known

  /**
   * Administrative activity status (FHIR `Patient.active`). Whether this person is still a CURRENT
   * patient of the facility. An inactive record — moved away, transferred elsewhere, lost to
   * follow-up — drops out of the active-patient list and out of appointment reminders (you do not
   * chase a follow-up with someone who is no longer a patient here), yet stays findable by explicit
   * search, stays a duplicate-registration candidate, and the mark is REVERSIBLE like any field.
   *
   * THREE distinct facts, deliberately separate:
   * - `active === false` is ADMINISTRATIVE (no longer followed here) — this field;
   * - `deceasedBoolean` is a CLINICAL fact about the person (death);
   * - `deletedAt`/`mergedInto` are RECORD-lifecycle (soft-delete / merge tombstone).
   *
   * Tri-state like `deceasedBoolean`: ABSENT means active (FHIR default, and how every legacy record
   * reads), an explicit `true` is a meaningful "confirmed active" (how the mark is reversed), and
   * `false` is inactive. Exclusions test `active === false`, never `!active`, so an absent value is
   * never mistaken for inactive. Sealed at rest like every nominative field.
   */
  active?: boolean

  /**
   * PROVISIONAL identity (§7.1). The record was opened for a person who could not state who they
   * are — unconscious at the emergency desk, a woman without papers presenting for ANC — so care is
   * traced without a declared name. It is REVERSIBLE: once the person is identified the flag is
   * cleared and the real identity written through the normal edit path (reconciliation, no mass
   * rewrite), or the provisional record is merged into the identified one (`mergePatients`
   * preserves the survivor's identity).
   *
   * ABSENT means the identity is the declared one — the default. Because the default is false, code
   * tests plain truthiness (`patient.provisionalIdentity`), unlike the tri-state
   * `active`/`deceasedBoolean` whose meaningful non-default is an explicit `false`.
   *
   * DISPLAY only: it renders as the reserved `PROV-` prefix on the readable id
   * (`formatDisplayReadableId`) and an "identité provisoire" badge. The stored `readableId` and its
   * fixed `PREFIX-YYSEQCHK` format (check character) are NEVER altered. Sealed at rest like every
   * nominative field — a plain flag, not a clearKey.
   */
  provisionalIdentity?: boolean

  /**
   * Mother's patient record (UUID) — the link that makes mother-child follow-up possible (PMI,
   * PTME, sibling vaccination coverage). Siblings are NOT stored: they are children sharing a mother,
   * derived at read.
   *
   * Writes that set `motherId` are fail-closed: `setMotherLink` for the product path,
   * and repository `assertWrite` for every create/update that touches the field — male "mother",
   * inverted birth order, and extreme maternal age are refused before the journalled write.
   *
   * Resolved THROUGH merge, never repointed. `mergePatients` leaves the children's references
   * untouched, and gives a survivor without a mother the absorbed record's: a `motherId` pointing at a record later absorbed into another still
   * reaches the survivor via `resolveMerged`, and a mother finds her children by scanning the
   * `mergedAliasIds` of her own id. Sealed at rest like every nominative field.
   */
  motherId?: string

  /**
   * Household grouping key (a UUID). Patients sharing it are members of the same household —
   * the group beyond the mother↔child link: spouses, an extended concession, co-resident
   * relatives, useful for family-based ANC and outreach. The household itself is NOT an entity: like
   * siblings, its members are DERIVED at read from the shared key (`listHouseholdMembers`), so there is
   * no roster to keep in sync across workstations.
   *
   * This is an OPAQUE group id, NOT a patient reference: it is never run through `resolveMerged` /
   * `mergedAliasIds` (those translate patient ids across a merge chain, meaningless for a group key).
   * A merge fills the survivor's household from the absorbed record where the survivor has none, so the
   * person stays in their household; where both have one, the survivor's stands. Cleared with `''` (a real change), never `undefined`.
   * Sealed at rest; a raw Dexie scan cannot see it, so grouping runs on the in-memory index like name
   * search does.
   */
  householdId?: string

  /**
   * This patient is the HEAD of their household — the reference person for the family unit.
   * Drift-resistant by construction: each member owns its own flag, so there is no shared "head
   * pointer" to keep consistent across offline stations. A soft designation (display/ordering, not a
   * gate); if two stations both set it, the grouping view resolves the tie deterministically rather
   * than the write layer enforcing exactly-one-head. Meaningful only while `householdId` is set.
   * Sealed at rest; toggled with an explicit boolean (never `undefined`, which the repository drops).
   */
  householdHead?: boolean

  /**
   * Dwelling attributes of this patient's household (§7.3) — geolocation, structure, network
   * access. Consistent with the "attributes, not an entity" model of the household: there
   * is no household record to hang the dwelling on, so it is carried on the HEAD's patient record and
   * resolved for the whole household at read (`householdHousing`). Optional and backward-compatible —
   * a record written before this field, or a household with no dwelling recorded, simply omits it.
   * Sealed at rest like every nominative field (the GPS coordinates locate a home — PHI), not a
   * clearKey, so no wire/seal allow-list change.
   */
  housing?: HouseholdHousing

  /**
   * NON-destructive merge: if set, this record was merged INTO the designated primary record (its
   * UUID). The record is also soft-deleted (tombstone) but NEVER destroyed — merge stays reversible
   * and audited.
   */
  mergedInto?: string

  // DERIVED indexed fields (dedup) — recalculated by derivePatientFields() on every write
  familyNormalized: string
  givenNormalized: string
  familyPhonetic: string
  /** One phonetic key per family name token (multiEntry index) — compound/particle names. */
  phoneticTokens?: string[]
  phoneDigits?: string
  birthYear?: number
}
