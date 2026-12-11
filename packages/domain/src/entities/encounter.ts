import type { SyncMeta } from '../syncMeta'
import type { CodeableConcept } from '../coding'
import type { ValueType } from '@kenelafia/core/valueType'
import type { FormAnswers, FormDefinition } from '../forms'

/**
 * Provider role in an encounter. Maps to FHIR v3-ParticipationType on export
 * (`domain/encounterPerformer.ts`); `primary` is the responsible clinician.
 */
export type EncounterRole = 'primary' | 'assisting' | 'supervising' | 'clerk'

/**
 * One provider and their role — FHIR `Encounter.participant`. Captured at the visit so attribution
 * is independent of who later opens, signs or prints the record.
 */
export interface EncounterPerformer {
  /** `User.id` of the provider. Referenced as a FHIR `Practitioner` on export. */
  practitionerId: string
  role: EncounterRole
}

export interface Encounter extends SyncMeta {
  kind: 'Encounter'
  patientId: string
  pregnancyId?: string
  type: CodeableConcept // CPN1..CPN4, HOSP…
  status: 'in-progress' | 'finished' | 'cancelled'
  periodStart: string
  periodEnd?: string
  gestationalAgeDays?: number // gestational age frozen at visit
  /**
   * Providers at visit time — see `EncounterPerformer`. Report attribution uses the `primary`
   * performer, not whoever generates the document later.
   */
  performers?: EncounterPerformer[]
  nextAppointmentDate?: string
  /**
   * The clinician marked this visit sensitive (HIV, mental health, violence…): it then opens only
   * with `clinical:read:sensitive`, whatever else the reader's role allows, and the till never
   * prints the act. Absent or `false` is an ordinary visit; the mark is cleared with an explicit
   * `false`.
   *
   * Cleartext clearKey (`sealedCleartext.ts`): a keyless gate must read the mark without the DEK.
   * Discloses that a visit is sensitive, never why (content stays in `enc`).
   */
  sensitive?: boolean
}

// `string[]` = coded concept with multiple answers (e.g. danger signs).
export type ObservationValue = number | string | boolean | string[]

export interface ObservationComponent {
  code: CodeableConcept
  valueType: ValueType
  value: ObservationValue
  unit?: string
  unitCode?: string
}

/**
 * Provenance of a system-derived value. Stamped at write, never recomputed on read — so a later
 * threshold change cannot make an old stamp look like a clinician's judgement. Built by
 * `clinical/derivation.ts`.
 */
export interface DerivationProvenance {
  /**
   * Stable identity of the derivation. For form-calculated fields this is the `calculatedExpression`
   * that ran.
   */
  rule: string
  /** Headline version of the clinical content pack in force at derivation time. */
  contentVersion: string
  /**
   * SHA-256 of the signed content pack (`'unsigned'` when none is embedded — missing vs unsigned
   * are different facts).
   */
  contentHash: string
  /** Inputs outside the signed pack that change the result (mostly site configuration). */
  params?: Record<string, string>
}

/**
 * Back-link from an observation to the form field that produced it. `formCode` scopes `linkId`
 * (unique only within a form); version lives on `FormResponse`, not duplicated here.
 */
export interface ObservationSource {
  /** `FormDefinition.code` that scopes `linkId`. */
  formCode: string
  /** `FormItem.linkId` of the field that produced this fact. */
  linkId: string
}

export interface Observation extends SyncMeta {
  kind: 'Observation'
  patientId: string // denormalized → longitudinal follow-up
  encounterId: string
  pregnancyId?: string
  code: CodeableConcept // WHAT (weight, BP, fundal height…)
  conceptCode: string // scalar local code, durable indexed key (longitudinal series)
  valueType: ValueType
  value?: ObservationValue // XOR components
  unit?: string
  unitCode?: string // UCUM
  components?: ObservationComponent[] // e.g. BP = systolic + diastolic
  /**
   * Parent observation for a repeated structured group (`components` only covers fixed pairs like
   * BP). Child→parent id (not a containment array): append-only store cannot rewrite a parent's
   * member list when a member is corrected.
   */
  parentId?: string
  status: 'preliminary' | 'final' | 'amended' | 'corrected' | 'entered-in-error'
  effectiveDateTime: string // clinical time of measurement
  supersedes?: string // correction = new observation replacing the old one
  /** Form field that produced this fact — see `ObservationSource`. Absent for derived values. */
  sourceForm?: ObservationSource
  derived?: boolean // persisted computed → Observation.derivedFrom, outside conflicts
  /**
   * Recipe of a `derived` value — required wherever `derived` is true. Enforced by
   * `derivationStamped.test.ts`.
   */
  derivedFrom?: DerivationProvenance
}

/**
 * Record of the entry (questions + answers), not a copy of the observations. `formVersion` is
 * frozen and resolves against `FormDefinitionEntity` under the same (`formCode`, `formVersion`).
 */
export interface FormResponse extends SyncMeta {
  kind: 'FormResponse'
  patientId: string
  encounterId: string
  pregnancyId?: string
  formCode: string
  formVersion: string // frozen form version used
  status: 'in-progress' | 'completed'
  answers: FormAnswers
}

/**
 * Form definition frozen at one version. Dexie unique `&[code+formVersion]` prevents a second
 * definition for the same version, so responses stay replayable.
 */
export interface FormDefinitionEntity extends SyncMeta {
  kind: 'FormDefinition'
  code: string
  formVersion: string
  status: 'draft' | 'active' | 'retired'
  definition: FormDefinition
}
