import type { SyncMeta } from '../syncMeta'
import type { ReportSignature } from './signature'

export type MedicationForm =
  'tablet' | 'capsule' | 'syrup' | 'injectable' | 'ointment' | 'solution' | 'other'

/**
 * Stock item (`pharmacy` module). The movement journal is the SSOT for stock; last-writer-wins
 * on a replicated counter would swallow concurrent dispensations.
 */
export interface StockItem extends SyncMeta {
  kind: 'StockItem'
  label: string
  form?: MedicationForm
  /** Dispensing unit ("tablet", "bottle", "ampoule"). */
  unit: string
  /**
   * On-hand quantity. On an item returned by `apps/web/src/repo/pharmacy.ts` it is DERIVED from the
   * movement journal on every read.
   *
   * ⚠️ The STORED value is never maintained (it stays at the 0 it was created with): read stock
   * through `repo/pharmacy.ts`, never straight off the repository or the table. It never replicates.
   */
  quantityOnHand: number
  /** Reorder alert threshold (low stock if stock ≤ threshold). */
  reorderThreshold?: number
  /** Current lot expiry (YYYY-MM-DD). */
  expiryDate?: string
  batchNumber?: string
}

export type StockMovementType = 'in' | 'out' | 'adjustment' | 'dispense'

/** APPEND-ONLY stock movement (immutable fact). `delta` = SIGNED effect on `quantityOnHand`. */
export interface StockMovement extends SyncMeta {
  kind: 'StockMovement'
  stockItemId: string
  type: StockMovementType
  /** Signed effect on stock: in > 0; out/dispense < 0; adjustment signed. */
  delta: number
  at: string
  reason?: string
  /** Patient beneficiary of a dispense (if applicable). */
  patientId?: string
  /** Source prescription when this movement is a linked dispensation (medication circuit). */
  prescriptionId?: string
  /** Zero-based index into `Prescription.lines` (stable id, aligned with FHIR MedicationRequest id). */
  prescriptionLineIndex?: number
  /** Invoice issued for this dispensation (medication circuit → billing), when applicable. */
  invoiceId?: string
  /**
   * Lot/batch this movement affected. An `in` declares the lot received (with its
   * `expiryDate`); an `out`/`dispense` records the lot it drew from (FEFO). Absent on legacy movements
   * and on adjustments with no lot — those aggregate under an "unspecified" batch. Per-batch on-hand is
   * DERIVED from these deltas (the journal stays the SSOT), never a second stored counter.
   */
  batchNumber?: string
  /** The lot's expiry (YYYY-MM-DD), carried on the movement so a batch view needs only the journal. */
  expiryDate?: string
}

// ─────────────────────────────────────────────────────────────────────────────
// Prescription / e-prescribing (module `prescription`) — FHIR MedicationRequest pivot.
// ⛔ §7 STOP POINT (MEDICAL LOGIC). The medication catalog, the posology and any
// interaction/allergy checking touch patient care: they require validation by a qualified health
// professional before any real use. The application NEVER computes or suggests a dose — the posology
// is entirely ENTERED by the prescriber (no decision support).
// ─────────────────────────────────────────────────────────────────────────────

// An administered vaccine dose is `Immunization` (see `./immunization.ts`), not a second, flatter
// entity: without lot expiry and status, a dose record could neither be narrowed by a recall nor
// drive a coverage worklist.

export type PrescriptionStatus = 'active' | 'completed' | 'cancelled'

/** Route of administration (stable English codes; French display comes from i18n). */
export type MedicationRoute =
  | 'oral'
  | 'iv' // intravenous
  | 'im' // intramuscular
  | 'sc' // subcutaneous
  // Intradermal — the BCG route, and the one vaccination cannot express without it. Added with the
  // `Immunization` entity rather than folded into `cutaneous`, which is a different depth.
  | 'intradermal'
  | 'cutaneous'
  | 'ophthalmic'
  | 'otic'
  | 'nasal'
  | 'rectal'
  | 'vaginal'
  | 'inhaled'
  | 'sublingual'
  | 'other'

/**
 * What a structured dose is counted in: one dispensing unit of the line's form (a tablet, a capsule),
 * milligrams, or millilitres.
 */
export type DoseUnit = 'unit' | 'mg' | 'mL'

/**
 * The posology as numbers, ENTERED by the prescriber (§7: never derived, never suggested). When
 * present, the dose barrier counts the daily dose from what is taken, rather than from the course
 * total divided by its length.
 */
export interface StructuredDose {
  /** Amount per take, > 0. */
  amount: number
  unit: DoseUnit
  /** Takes per day, whole, 1 to 24. On an "as needed" line: the most takes in a day. */
  timesPerDay: number
}

/**
 * One prescription line = ONE prescribed medication with its posology. FHIR `MedicationRequest`-aligned.
 * ⛔ §7: the posology (`dosage`, `frequency`, `durationDays`) is ENTERED by the prescriber — the
 * application neither derives nor suggests any value. `dispensedQuantity` is filled by the medication
 * circuit (pharmacy module) as dispensations happen; absent = nothing dispensed yet.
 */
export interface MedicationLine {
  /** Local catalog code of the medication (absent = free line outside the catalog). */
  code?: string
  /** Prescribed label as printed (INN + form + strength). */
  label: string
  /** INN (international nonproprietary name) alone — search / interoperability. */
  dci?: string
  form?: MedicationForm
  /** Dosage / concentration (e.g. "500 mg", "100 mg/5 mL"). */
  strength?: string
  /** ENTERED posology (e.g. "1 tablet morning and evening"). Free text — §7. */
  dosage: string
  route?: MedicationRoute
  /** Frequency (e.g. "3x/day", "every 8 h"). */
  frequency?: string
  /** Treatment duration in days (integer ≥ 1). */
  durationDays?: number
  /** Total quantity to dispense (dispensing units). */
  quantity?: number
  /** "As needed" treatment (PRN). */
  asNeeded?: boolean
  /** Why it is taken as needed (e.g. "if fever"). Only on an "as needed" line. */
  asNeededReason?: string
  /** The posology as numbers, beside the free text. Absent on lines written without it. */
  dose?: StructuredDose
  /** Extra instructions (e.g. "after meals"). */
  instructions?: string
  /** Quantity already dispensed by the pharmacy (medication circuit). Absent = nothing dispensed. */
  dispensedQuantity?: number
}

/**
 * PRESCRIPTION (e-prescribing). Issued in one gesture for a patient (and an optional encounter),
 * like the invoice. FHIR pivot = `MedicationRequest` (one resource per line). The `completed` status
 * can be DERIVED from the medication circuit (all lines dispensed); `cancelled` is explicit.
 * ⛔ §7 STOP POINT: see the header block above (clinical validation required).
 */
export interface Prescription extends SyncMeta {
  kind: 'Prescription'
  patientId: string
  /** Attached encounter (optional — prescribing outside an encounter is allowed). */
  encounterId?: string
  /** Prescriber (= ctx.userId at issuance). */
  prescriberId: string
  prescribedAt: string // ISO
  status: PrescriptionStatus
  lines: MedicationLine[]
  /**
   * Integrity seal over the prescribed content.
   *
   * The prescription is the most-forged clinical document, and it was the ONLY signed-document type
   * here that carried no fingerprint at all — reports, certificates and radiology reports were all
   * sealed. Any later alteration of a prescribed line changes the hash and is detectable.
   */
  seal?: ReportSignature
  notes?: string
  cancelledAt?: string
  cancelReason?: string
  /**
   * REVISION chaining — the previous prescription this one replaces.
   *
   * A prescription is NEVER edited in place: revising a treatment (a new dose, a new duration,
   * re-prescribing at the next visit) creates a NEW `Prescription` that carries `supersedes = <old id>`,
   * and the old one is left untouched. This is the same append-only chaining as `Observation.supersedes`
   * and `ClinicalReport.supersedes` — the arrow points new→old, the new row carries the link, nothing
   * existing is mutated, and a prescription that already has a successor cannot be revised again.
   *
   * A superseded prescription drops out of the active-treatment list (its successor took over); this is
   * DERIVED from the presence of a successor pointing back to it (`isPrescriptionSuperseded`), never a
   * stored status flip — so it survives the successor later being cancelled or expiring. Cleartext,
   * Dexie-indexed clearKey (like the two entities above) so the head lookup is O(index); absent on a
   * prescription that revises none.
   */
  supersedes?: string
}

/**
 * PRESCRIPTION TEMPLATE: lines a prescriber writes often — an antimalarial course, an
 * antenatal supplement — kept under a name to start a prescription from. Not a prescription: no
 * patient, no seal, never issued. A new prescription copies its lines, the prescriber reads and
 * adapts each one, and the prescription is checked and sealed like any other. ⛔ §7: the lines are
 * the prescriber's own words, not validated content.
 */
export interface PrescriptionTemplate extends SyncMeta {
  kind: 'PrescriptionTemplate'
  name: string
  lines: MedicationLine[]
  /** Who wrote it. */
  ownerId: string
  /** Offered to every prescriber of the facility, not only its owner. */
  shared: boolean
  /** Archived templates are kept but no longer offered. */
  active: boolean
}

/** Where a medicine the patient takes outside this facility's prescriptions comes from. */
export type MedicationStatementSource = 'self-medication' | 'traditional' | 'other-prescriber'

/** Subset of FHIR `MedicationStatement.status`. */
export type MedicationStatementStatus = 'active' | 'stopped' | 'entered-in-error'

/**
 * A medicine the patient says they take that no prescription of this facility covers: bought
 * without one, a traditional remedy, or prescribed elsewhere. It is what the patient or a letter
 * reports, not an order: nothing is dispensed, billed or sealed from it. It joins the active
 * treatments the prescription checks and the reconciliation read.
 *
 * ⛔ §7 — recording one never asserts that it is safe; the checks that read it are draft content.
 */
export interface MedicationStatement extends SyncMeta {
  kind: 'MedicationStatement'
  /** Cleartext. */
  patientId: string
  /** Cleartext: the active list. */
  status: MedicationStatementStatus
  /** Cleartext: chronology. ISO-8601, UTC. */
  recordedAt: string
  /** Sealed. */
  source: MedicationStatementSource
  /** Sealed: the name as reported, or the catalogue label when one was picked. */
  label: string
  /** Sealed: catalogue code when one was picked — what lets the checks recognise the molecule. */
  code?: string
  /** Sealed: international non-proprietary name, when known. */
  dci?: string
  /** Sealed: how it is taken, as reported ("1 comprimé le soir"). */
  dosage?: string
  /** Sealed: who prescribed it, which remedy, where it is bought. */
  sourceDetail?: string
  /** Sealed: who recorded it (`User.id`). */
  recordedBy: string
  /** Sealed: the visit it was recorded in, if any. */
  encounterId?: string
  /** Sealed: when it was marked stopped or entered in error, and by whom. */
  closedAt?: string
  closedBy?: string
}
