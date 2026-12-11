import type { SyncMeta } from '../syncMeta'

/**
 * Where an uncoded term stands in the coding queue.
 *
 * - `proposed` — a clinician wrote a term the signed pack has no code for; it waits in the queue.
 *   The term is kept and counted, but stays OUT of the research export.
 * - `mapped` — a terminologist assigned it a controlled code (`assignedCode`); the fact is
 *   exportable under that code.
 * - `rejected` — a terminologist decided it is not a codeable clinical fact (a typo, a duplicate, a
 *   sentence). It stays recorded so the queue does not bring it back, and never exports.
 *
 * The two terminal states are reached only from `proposed`: a decision, once made, is not silently
 * re-made under per-field LWW. Re-opening a decision is a deliberate act (a new uncoded term), never
 * a concurrent overwrite.
 */
export type UncodedTermState = 'proposed' | 'mapped' | 'rejected'

/**
 * A clinical term a clinician typed in free text because the signed pack has no code for it, kept
 * in a queue until a terminologist codes it or dismisses it.
 *
 * Only controlled, coded values cross the research boundary, because free text can hide PHI (a
 * name, a village, a phone number). A term the pack does not carry is therefore stored as a
 * `valueType: 'string'` observation, and `clinicalFacts.scalarFacts` drops it from the export. Left
 * there, the clinical fact is lost to analysis SILENTLY: no error, no queue, no trace a
 * terminologist could use to grow the pack from real field demand.
 *
 * This record keeps the term in sight. Recording the diagnosis is never blocked and the term is
 * never thrown away: it is filed against its source observation and encounter (clinical
 * traceability intact) and waits for a decision. Once `mapped`, the fact reaches the research
 * export under its `assignedCode`; while `proposed` or `rejected` it is kept and counted, never
 * exported. In every state its free text stays inside the envelope, so the boundary holds by
 * construction.
 *
 * The `Observation` remains the source of the free text; this record carries it to the queue.
 */
export interface UncodedTerm extends SyncMeta {
  kind: 'UncodedTerm'
  /** Cleartext FK — denormalised for the same longitudinal reason as `Observation.patientId`. */
  patientId: string
  /** Cleartext FK — the consultation the term was written at. */
  encounterId: string
  /** Cleartext FK — the source `Observation` whose free-text value waits for a code. */
  obsId: string
  /**
   * Cleartext: clinical instant of the source observation, copied at capture. Carried here so the
   * export is self-contained (an OMOP fact needs its event date) and so the queue can be read
   * chronologically without opening every envelope. A plain date is not PHI, and it is the SAME
   * date the source observation already exposes in clear (`effectiveDateTime`).
   */
  effectiveDateTime: string
  /** Cleartext: drives the queue index (`[del+state]`) — read without decrypting. */
  state: UncodedTermState
  /**
   * Sealed: the concept the free text was entered under (e.g. `diagnostic-principal`). Not PHI in
   * itself, but it is clinical-catalogue content and no query needs it outside the envelope — the
   * queue is filtered by `state`, and grouping by concept happens after decryption on the
   * workstation, exactly as activity counts by act code do.
   */
  conceptCode: string
  /** Sealed: what the clinician typed, verbatim — potential PHI, never leaves the envelope. */
  typedText: string
  /**
   * Sealed: the CONTROLLED code a terminologist assigned to the term, set together with
   * `state: 'mapped'`. This — and only this — is what the export emits; `typedText` and
   * `retainedLabel` never do.
   */
  assignedCode?: string
  /** Sealed: the label kept beside the assigned code when the term is mapped. Never exported. */
  retainedLabel?: string
  /** Sealed: why the term was rejected, when it was. Free text, never exported. */
  rejectionReason?: string
}
