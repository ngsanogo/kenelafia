import type { SyncMeta } from '../syncMeta'
import type { AdministrativeGender } from './patient'

export interface Pregnancy extends SyncMeta {
  kind: 'Pregnancy'
  patientId: string
  status: 'ongoing' | 'completed' | 'aborted' | 'unknown'
  lmp?: string // LMP 'YYYY-MM-DD' — SINGLE SOURCE, entered at pregnancy opening
  lmpCertain?: boolean
  edd?: string // EDD (LMP+280d or ultrasound)
  eddMethod?: 'lmp' | 'ultrasound' | 'clinical'
  /**
   * Term convention (days) that produced `edd` — 280 (WHO) or 287 (common FR practice), per site.
   *
   * Stored because the setting is MUTABLE site configuration: once it changes, an older `edd` can no
   * longer be re-derived from `lmp`, and nobody can tell which convention was in force. The date
   * itself stays faithful; without this field it is the DERIVATION that becomes unreplayable.
   */
  gestationDays?: number
  gravida?: number // gravidity
  para?: number // parity
  /** Extended GPA (gravidity, parity, abortions, stillbirths). */
  abortions?: number
  stillbirths?: number
  livingChildren?: number
  termBirths?: number
  pretermBirths?: number
  priorCesarean?: boolean
  fetuses?: number // fetus count (multiple pregnancy)
  /** Closure — delivery details (date, mode, outcome). */
  deliveryDate?: string
  deliveryMode?: string // VS_MODE_ACCOUCHEMENT code
  deliveryOutcome?: string // VS_ISSUE_GROSSESSE code
  deliveryNotes?: string
}

/** How labour began. Drives nothing automatically; it is an outcome variable. */
export type LaborOnset = 'spontaneous' | 'induced' | 'cesarean-before-labor'

/** How the placenta was delivered — the third stage, where haemorrhage happens. */
export type PlacentaDelivery = 'spontaneous' | 'directed' | 'manual'

/** Perineal tear grade (1–4). Absent = no tear recorded; `0` is not used, absence means absence. */
export type PerinealTearGrade = 1 | 2 | 3 | 4

/**
 * Outcome for ONE baby. A delivery carries an ARRAY of these.
 *
 * This is the fix for the twin problem: `Pregnancy.deliveryOutcome` was a single code, so a multiple
 * birth in which one twin lived and one was stillborn collapsed into one answer — and whichever was
 * recorded, the record lied about the other.
 */
export interface BirthRecord {
  /** Birth order within this labour (1 = first born). */
  order: number
  outcome: 'live-birth' | 'stillbirth-fresh' | 'stillbirth-macerated'
  sex?: AdministrativeGender
  /** Birth weight in GRAMS — integer, never kilograms. The single strongest predictor of neonatal death. */
  birthWeightGrams?: number
  birthLengthCm?: number
  headCircumferenceCm?: number
  /** Apgar at 1, 5 and 10 minutes (0–10 each). Entered, never derived. */
  apgar1?: number
  apgar5?: number
  apgar10?: number
  /** Resuscitation performed (stimulation, bag-mask, intubation…), free text. */
  resuscitation?: string
  /**
   * The baby's OWN patient record, once created.
   *
   * A newborn is a patient, not a field: they need a chart, a growth curve and an immunisation
   * booklet from day one. So we link rather than duplicate — `Patient.motherId` closes the loop in
   * the other direction.
   */
  newbornPatientId?: string
  notes?: string
}

/**
 * A DELIVERY — labour, its conduct, its complications, and one row per baby.
 *
 * `Pregnancy` keeps `deliveryDate`/`deliveryMode`/`deliveryOutcome` as its SUMMARY, but this entity
 * is the source of truth: `recordDelivery` writes both in one operation, so the two can never drift.
 * Reading the summary is fine; writing it directly is not.
 *
 * ⛔ §7 — obstetric management is medical logic. This entity RECORDS, it never advises: no
 * partogram alert line, no "act now" threshold is embedded here. Those need a qualified health
 * professional.
 */
export interface Delivery extends SyncMeta {
  kind: 'Delivery'
  patientId: string
  /** Cleartext FK — the antenatal record this labour closes. */
  pregnancyId?: string
  /** Cleartext FK — the consultation during which the birth took place. */
  encounterId?: string
  /** Cleartext: `in-labor` drives the labour-ward board; `completed` closes the pregnancy. */
  status: 'in-labor' | 'completed'
  /** Cleartext: chronology. Absent while still in labour. */
  deliveredAt?: string
  /** Sealed: when labour began — the denominator of every duration. */
  laborOnsetAt?: string
  laborOnset?: LaborOnset
  /** Sealed: `VS_MODE_ACCOUCHEMENT` code, reused from the antenatal value set. */
  deliveryMode?: string
  /** Sealed: cephalic, breech, transverse… free text, no coded set validated yet (§7). */
  fetalPresentation?: string
  /** Sealed: who conducted the delivery (`User.id`). */
  attendantId?: string
  /** Sealed: place, when it was not this facility (born at home, born on the way). */
  placeOfBirth?: string
  episiotomy?: boolean
  perinealTear?: PerinealTearGrade
  placentaDelivery?: PlacentaDelivery
  retainedPlacenta?: boolean
  /** Sealed: estimated blood loss in millilitres — the postpartum-haemorrhage variable. */
  estimatedBloodLossMl?: number
  /** Sealed: coded complications (ICD-10 where known), free-form otherwise. */
  complications?: string[]
  /** Sealed: one row per baby. Empty while in labour. */
  births?: BirthRecord[]
  notes?: string
}
