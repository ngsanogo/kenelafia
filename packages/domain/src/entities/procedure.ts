import type { SyncMeta } from '../syncMeta'

/**
 * A `Procedure` records an act that HAS been performed, so `completed` is its one state — the FHIR
 * `Procedure.status` it is exported under. Nothing plans an act or records one as not done; add a
 * state with the screen that writes it.
 */
export type ProcedureStatus = 'completed'

/** Side of a paired body structure. Absent = not applicable (a laparotomy has no side). */
export type ProcedureLaterality = 'left' | 'right' | 'bilateral'

/**
 * Activity family of an act. Frozen on the record alongside `label`, deliberately: an activity
 * report must keep grouping past acts even after the catalogue is re-versioned or a code retired.
 */
export type ProcedureCategory =
  'nursing' | 'minor-surgery' | 'surgery' | 'obstetric' | 'diagnostic' | 'emergency' | 'other'

/**
 * A clinical act PERFORMED on a patient — the fact, not its price. Independent of billing: an act
 * performed free of charge is still recorded here, and this is the source FHIR `Procedure` / OMOP
 * `procedure_occurrence` exports read, not an invoice line.
 *
 * `code`/`label` are frozen at record time from `clinical/procedureCatalog.ts` — the catalogue may
 * be re-versioned later, and a past act must keep the wording under which it was recorded (same
 * rule as `InvoiceLine`'s frozen unit price).
 *
 * ⛔ §7 — the catalogue's clinical content is draft and needs validation by a qualified health
 * professional before it can be relied upon. The ENTITY is safe; the LIST is not yet.
 */
export interface Procedure extends SyncMeta {
  kind: 'Procedure'
  patientId: string
  /** Cleartext: drives the worklist. */
  status: ProcedureStatus
  /** Cleartext: chronology of the chart. ISO-8601, always UTC. */
  performedAt: string
  /** Cleartext FK — the consultation during which the act took place, when there is one. */
  encounterId?: string
  /** Sealed: catalogue code of the act (SSOT `clinical/procedureCatalog.ts`). */
  code: string
  /** Sealed: label frozen at record time — never re-resolved from the catalogue. */
  label: string
  /** Sealed: activity family, frozen with the label for the same reason. */
  category: ProcedureCategory
  /** Sealed: who performed it (`User.id`). Distinct from `createdBy`, who merely typed it in. */
  performerId?: string
  /** Sealed: body region, free text (the catalogue carries no body-site axis). */
  bodySite?: string
  /** Sealed: side, when the act has one. */
  laterality?: ProcedureLaterality
  /** Sealed: ICD-10 code of the condition justifying the act — makes appropriateness measurable. */
  indicationCode?: string
  /** Sealed: how it went, including complications. Free text. */
  outcome?: string
  /** Sealed: free-text detail. */
  notes?: string
}
