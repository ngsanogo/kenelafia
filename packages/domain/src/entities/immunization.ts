import type { SyncMeta } from '../syncMeta'
import type { MedicationRoute } from './pharmacy'

/** Lifecycle of a dose. Subset of FHIR `Immunization.status`. */
export type ImmunizationStatus = 'completed' | 'entered-in-error' | 'not-done'

/**
 * An ADMINISTERED vaccine dose.
 *
 * A structured record answers two questions a free-text status cannot: **who received lot X** (a
 * manufacturer recall or an adverse-event investigation reaches its cohort only through the lot)
 * and **who is overdue** (which needs a dose number and a schedule to compare against).
 *
 * `vaccineCode`/`label` are frozen at administration time, for the same reason as `Procedure`: a
 * catalogue re-version must not rewrite what a child's booklet says was given.
 *
 * ⛔ §7 — the vaccine catalogue and the EPI schedule are DRAFT clinical content. A due date computed
 * from an unvalidated schedule must not be presented as authoritative.
 */
export interface Immunization extends SyncMeta {
  kind: 'Immunization'
  patientId: string
  /** Cleartext: worklist and coverage counts. */
  status: ImmunizationStatus
  /** Cleartext: chronology. ISO-8601, always UTC. */
  administeredAt: string
  /** Cleartext FK — the session/consultation during which the dose was given. */
  encounterId?: string
  /** Sealed: catalogue code of the vaccine (SSOT `clinical/vaccineCatalog.ts`). */
  vaccineCode: string
  /** Sealed: label frozen at administration time. */
  label: string
  /**
   * Sealed: rank of this dose in the vaccine's series (1-based). Absent when the site records a
   * dose it cannot rank — better an unranked dose than a guessed rank, which would silently make a
   * child look up to date.
   */
  doseNumber?: number
  /** Sealed: manufacturer lot — the ONLY key a recall can follow. */
  lotNumber?: string
  /** Sealed: lot expiry (YYYY-MM-DD). */
  expiryDate?: string
  /** Sealed: anatomical site of injection. */
  site?: string
  /** Sealed: route of administration. */
  route?: MedicationRoute
  /** Sealed: who administered it (`User.id`). */
  performerId?: string
  /** Sealed: reason, when `status === 'not-done'` (contraindication, refusal, stock-out). */
  notGivenReason?: string
  /** Sealed: adverse event following immunisation, free text. */
  adverseEventNote?: string
  /** Sealed: free-text detail. */
  notes?: string
}
