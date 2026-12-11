import type { SyncMeta } from '../syncMeta'

/**
 * Lifecycle of a problem. FHIR `Condition.clinicalStatus`, minus the two states nobody here would
 * distinguish reliably (`relapse` vs `recurrence`).
 */
export type ConditionClinicalStatus = 'active' | 'recurrence' | 'remission' | 'resolved' | 'inactive'

/** How sure the clinician is. FHIR `Condition.verificationStatus`. */
export type ConditionVerificationStatus =
  'unconfirmed' | 'provisional' | 'confirmed' | 'refuted' | 'entered-in-error'

/**
 * A CURATED problem — a condition a clinician asserts this patient has.
 *
 * Complements, and never replaces, the projection over diagnosis observations: that view
 * answers "what was recorded", which is free and useful, but cannot say whether a problem is still
 * ACTIVE, when it STARTED, or that it has been RESOLVED — the three facts chronic follow-up is made
 * of. It also had no way to carry a comorbidity that was never the reason for a visit.
 *
 * `label` is frozen at record time, like every other coded record here.
 *
 * ⛔ §7 — `icd10` is a CANDIDATE annotation, not a validated coding, and the disclosure barrier
 * still governs whether it leaves the device.
 */
export interface Condition extends SyncMeta {
  kind: 'Condition'
  patientId: string
  /** Cleartext: drives the active-problem index. */
  clinicalStatus: ConditionClinicalStatus
  /** Cleartext: when this problem was ADDED to the list (not when it began — see `onsetDate`). */
  recordedAt: string
  /** Cleartext FK — the consultation at which it was asserted, when there was one. */
  encounterId?: string
  /** Sealed: local diagnosis answer code — stable identity, shared with the projection. */
  code: string
  /** Sealed: label frozen at record time. */
  label: string
  /** Sealed: the concept the code belongs to (`diagnostic-general`…), for deduplication. */
  conceptCode?: string
  /** Sealed: CANDIDATE ICD-10 annotation (§7), present only when an operator's coding pack names the code. */
  icd10?: string
  verificationStatus?: ConditionVerificationStatus
  /**
   * Sealed: when the problem BEGAN, as known ('YYYY-MM-DD'). Distinct from `recordedAt`: a diabetes
   * diagnosed today may have started years ago, and treating the two as one makes every duration
   * statistic wrong.
   */
  onsetDate?: string
  /** Sealed: when it resolved ('YYYY-MM-DD'). Set together with `clinicalStatus: 'resolved'`. */
  abatementDate?: string
  /**
   * Sealed: is this the PRINCIPAL problem of the encounter it was asserted at?
   *
   * This is what makes comorbidity codable. The consultation form carries one coded diagnosis plus a
   * free-text `diagnostic-secondaire`; a secondary condition recorded here is coded, so severity
   * adjustment and multimorbidity cohorts become possible for the first time.
   */
  isPrimary?: boolean
  notes?: string
}

/**
 * ENROLMENT of a patient in a longitudinal programme.
 *
 * A programme was, until now, a FORM (`ProgramDef.form`) — which describes what a clinician fills
 * in, and says nothing about the pathway: who is enrolled, in which state, since when, and what
 * moved them there. That gap is why ANC lives in a bespoke `Pregnancy` entity with a flat `status`
 * and no history. Affordable exactly once; the second programme (TB, HIV, nutrition, EPI) would
 * need a third entity, and "one programme = one JSON" dies of it.
 *
 * The enrolment is the CONTAINER; `ProgramStateTransition` carries the movement. Nothing here is a
 * clinical fact — those stay in `Observation`.
 */
export interface ProgramEnrollment extends SyncMeta {
  kind: 'ProgramEnrollment'
  patientId: string
  /** `ProgramDef.id` from the signed catalogue. */
  programId: string
  enrolledAt: string // 'YYYY-MM-DD'
  /** Set when the pathway ends. An enrolment without this is ACTIVE. */
  exitedAt?: string
  /** Coded outcome at exit (delivered, cured, lost to follow-up, died, transferred). */
  outcome?: string
  /**
   * The clinical SUBJECT this enrolment follows, when the programme has one — `Pregnancy.id` for
   * ANC. Present because a patient can be enrolled in ANC more than once in a lifetime, and each
   * enrolment must attach to the right pregnancy; a patient-level link alone would merge the
   * follow-up of two pregnancies into one unreadable series.
   */
  subjectId?: string
}

/**
 * A dated MOVE of one workflow to one state. APPEND-ONLY.
 *
 * Deliberately carries no end date. A state ends where the next transition of the same workflow
 * begins, so closing a state writes nothing to the previous row. Under per-field LWW an `endDate`
 * would be a silent corruption channel: two workstations closing the same state each write it, LWW
 * keeps one, and the interval moves with no conflict reported. Deriving the end makes "one open
 * state per workflow" and "no overlapping states" true BY CONSTRUCTION, with no validator to keep
 * them true.
 *
 * Several workflows advance independently on the same enrolment: for ANC, follow-up status
 * (enrolled → followed → lost → delivered), risk level (low → high), and IPT status each move on
 * their own clock. That is why `workflowCode` is on the transition and not on the enrolment.
 */
export interface ProgramStateTransition extends SyncMeta {
  kind: 'ProgramStateTransition'
  enrollmentId: string
  /** Denormalised for indexed retrieval, exactly as `Observation.patientId` is. */
  patientId: string
  /** `ProgramWorkflowDef.code` from the signed catalogue. */
  workflowCode: string
  /** `ProgramStateDef.code` the workflow moves TO. */
  stateCode: string
  /** Clinical instant of the move — not the moment it was typed in. */
  effectiveAt: string
  /** Visit that caused the move, when there is one. */
  encounterId?: string
  /**
   * Why the state changed. Free text, and therefore NEVER crossing the research boundary — the
   * machine-readable answer is `stateCode`, this is the human note beside it.
   */
  reason?: string
  /**
   * Set when a catalogue rule proposed this move rather than a clinician choosing it. A transition
   * the system wrote must be distinguishable from one a midwife decided, for the same reason
   * `Observation.derived` exists: otherwise nobody can tell judgement from automation.
   */
  ruleCode?: string
}

// ─────────────────────────────────────────────────────────────────────────────
// AllergyIntolerance (structured allergies) — FHIR AllergyIntolerance pivot.
// ⛔ §7 STOP POINT (MEDICAL LOGIC). The allergen catalog and any future cross-check with
// prescriptions require validation by a qualified health professional. The application performs
// NO automatic medication–allergy interaction checking.
// ─────────────────────────────────────────────────────────────────────────────

export type AllergyClinicalStatus = 'active' | 'inactive' | 'resolved'
export type AllergyVerificationStatus = 'confirmed' | 'unconfirmed' | 'refuted'
export type AllergyCategory = 'medication' | 'food' | 'environment' | 'biologic' | 'other'
export type AllergyCriticality = 'low' | 'high' | 'unable-to-assess'
export type AllergyReactionSeverity = 'mild' | 'moderate' | 'severe'

/**
 * Structured allergy / intolerance for a patient. Distinct from the free-text `allergiesSummary`
 * on Patient (kept as legacy fallback). One record = one allergen with lifecycle (active → resolved).
 */
export interface AllergyIntolerance extends SyncMeta {
  kind: 'AllergyIntolerance'
  patientId: string
  /** Encounter where the allergy was recorded (optional). */
  encounterId?: string
  /** Local catalog code (`allergyCatalog.ts`) or `AUTRE` with a custom label. */
  allergenCode: string
  /** Display label — from catalog or free text when `allergenCode === 'AUTRE'`. */
  allergenLabel: string
  category: AllergyCategory
  clinicalStatus: AllergyClinicalStatus
  verificationStatus: AllergyVerificationStatus
  criticality?: AllergyCriticality
  /** Free-text reaction / manifestation (e.g. « urticaire », « choc anaphylactique »). */
  reaction?: string
  reactionSeverity?: AllergyReactionSeverity
  onsetDate?: string
  notes?: string
  recordedAt: string
  recordedBy: string
  resolvedAt?: string
  resolveReason?: string
}
