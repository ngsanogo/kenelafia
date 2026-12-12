/**
 * CONTENT invariants for a pushed entity payload — the write gate that reads INSIDE `patch`.
 *
 * ## Why this exists
 *
 * `validateWireChange` (./validation.ts) proves the ENVELOPE: `changeId` is a UUID v4, `entityType`
 * is a declared kind, `op` is a known verb, `patch` is a plain object. It never looks at a single
 * field inside `patch`. A client that skips the browser (and `/sync/push` is directly callable)
 * could therefore store a `Prescription` whose `lines` was the string `"x"`, or a medication line
 * with an empty posology, or a negative dispensed quantity, and it would replicate to every
 * workstation and the warehouse feed.
 *
 * The risk is not confidentiality, it is **patient safety** — a record that reads as a prescription
 * but is not one.
 *
 * ## ⛔ What this module deliberately does NOT do (§7 MEDICAL LOGIC)
 *
 * It enforces **structure**, never **clinical judgment**. The distinction is the whole design:
 *
 *  - A medication line with an empty posology is **incoherent data**. No clinician would defend it;
 *    refusing it is a data-integrity act. That is enforced here.
 *  - A medication line that interacts with the patient's other treatment is a **clinical finding**
 *    that a prescriber may legitimately overrule with full knowledge. `checkPrescriptionSafety`
 *    (`@kenelafia/domain/prescriptionSafety`) is documented as advisory for exactly that reason —
 *    "findings are returned; NOTHING is thrown here". Re-running it on the server and REFUSING the
 *    write would silently promote the host to a medical decision-maker and would overrule a
 *    prescriber who is accountable for the decision and has the patient in front of them.
 *
 * So interaction, allergy, dose-bound and pregnancy-contraindication rules are **not** enforced
 * here, and must not be added later without a §7 medical-director decision recorded in an ADR. That
 * residual — the server cannot tell a considered override from a bypass — stays named in
 * `docs/compliance/pre-production-gates.md` §D. Making it smaller is a clinical decision, not an
 * engineering one.
 *
 * ## Validate what is PRESENT, never require what is absent
 *
 * A push patch is a **field-wise delta**: an `update` carries only the fields that changed, and the
 * server merges them one by one (`mergePayloadFieldAware`). So "this field must exist" is not a
 * question the push path can ask — on an update, absence is the normal case and means "unchanged".
 *
 * Presence-conditional checking is also the only rule that survives a change of wire policy. Today
 * the full payload travels beside `enc` (the host is a trusted processor); under an
 * earlier policy it did not, and a sealed create carried the envelope alone. A gate written as "a
 * Prescription create MUST carry `lines`" would have been correct on one side of that decision and
 * would have parked every legitimate prescription on the other. **The server validates what it can
 * see.** What it cannot see, it does not pretend to have checked.
 *
 * ## Reporting rule (the health-data rules, inherited from ./validation.ts)
 *
 * A violation names a field PATH and a stable CODE — **never a value**. `patch` holds patient data,
 * and this verdict travels into logs and back to the client.
 */

import type { EntityKind, WireChange } from './types.js'
import {
  AGENDA_STEPS,
  MOTIVE_MAX_MINUTES,
  MOTIVE_MIN_MINUTES,
  isIsoDate,
  isValidWeekly,
} from './bookingSlots.js'
import { ROLE_PERMISSIONS, isRole } from './rbac.js'

/** Stable, translatable reason a payload field was refused. Never carries a value. */
export type PayloadInvariantCode =
  /** Field is present but of the wrong JSON type (expected object, array, string, number…). */
  | 'invariant.invalid_type'
  /** A string that is empty, or whitespace only, where content was required. */
  | 'invariant.blank'
  /** A number outside its allowed domain (negative count, non-integer day, zero quantity…). */
  | 'invariant.out_of_range'
  /** A value outside a CLOSED vocabulary (status, route of administration…). */
  | 'invariant.unknown_value'
  /** A timestamp that is not a parseable instant. */
  | 'invariant.invalid_date'
  /** An identifier field that is not a UUID v4. */
  | 'invariant.invalid_uuid_v4'
  /** `patch.kind` contradicts the change's own `entityType`. */
  | 'invariant.kind_mismatch'

/** A refused field: WHERE it is and WHY. Deliberately carries no value. */
export interface PayloadViolation {
  /** Dotted path inside `patch`, e.g. `lines[2].dosage`. */
  field: string
  code: PayloadInvariantCode
}

function violation(field: string, code: PayloadInvariantCode): PayloadViolation {
  return { field, code }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Present and non-blank once trimmed. Absent is NOT a violation — see the header. */
function blankIfPresent(
  patch: Record<string, unknown>,
  key: string,
  path: string,
): PayloadViolation | null {
  const v = patch[key]
  if (v === undefined) return null
  if (typeof v !== 'string') return violation(path, 'invariant.invalid_type')
  if (v.trim().length === 0) return violation(path, 'invariant.blank')
  return null
}

/** Present and a member of a CLOSED vocabulary. */
function vocabularyIfPresent(
  patch: Record<string, unknown>,
  key: string,
  path: string,
  allowed: ReadonlySet<string>,
): PayloadViolation | null {
  const v = patch[key]
  if (v === undefined) return null
  if (typeof v !== 'string') return violation(path, 'invariant.invalid_type')
  if (!allowed.has(v)) return violation(path, 'invariant.unknown_value')
  return null
}

/** Present and a parseable instant. Format is not pinned — `Date.parse` is the storage contract. */
function instantIfPresent(
  patch: Record<string, unknown>,
  key: string,
  path: string,
): PayloadViolation | null {
  const v = patch[key]
  if (v === undefined) return null
  if (typeof v !== 'string') return violation(path, 'invariant.invalid_type')
  if (Number.isNaN(Date.parse(v))) return violation(path, 'invariant.invalid_date')
  return null
}

/**
 * Present and a finite number inside `[min, +∞)`, integral when `integer` is set.
 *
 * `NaN`/`Infinity` are rejected as OUT OF RANGE rather than as a type error: they arrive as JSON
 * `null`-ish shapes only through a hand-built body, and calling them "not a number" when `typeof` says
 * they are would make the code confusing to read against the message it produces.
 */
function numberIfPresent(
  patch: Record<string, unknown>,
  key: string,
  path: string,
  opts: { min: number; integer?: boolean },
): PayloadViolation | null {
  const v = patch[key]
  if (v === undefined) return null
  if (typeof v !== 'number') return violation(path, 'invariant.invalid_type')
  if (!Number.isFinite(v) || v < opts.min) return violation(path, 'invariant.out_of_range')
  if (opts.integer && !Number.isInteger(v)) return violation(path, 'invariant.out_of_range')
  return null
}

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function uuidIfPresent(
  patch: Record<string, unknown>,
  key: string,
  path: string,
): PayloadViolation | null {
  const v = patch[key]
  if (v === undefined) return null
  if (typeof v !== 'string') return violation(path, 'invariant.invalid_type')
  if (!UUID_V4_RE.test(v)) return violation(path, 'invariant.invalid_uuid_v4')
  return null
}

/** First non-null verdict, or null. Keeps each invariant readable as a flat list. */
function firstOf(checks: readonly (() => PayloadViolation | null)[]): PayloadViolation | null {
  for (const check of checks) {
    const v = check()
    if (v) return v
  }
  return null
}

/**
 * Prescription status — CLOSED vocabulary, mirroring `PrescriptionStatus`
 * (`@kenelafia/domain/entities/pharmacy`).
 *
 * Restated here rather than imported because `@kenelafia/domain` depends on THIS package: importing
 * it back would close a cycle. `packages/domain/src/payloadInvariants.contract.test.ts` fails to
 * COMPILE if either vocabulary below drifts from the domain union it mirrors, so the duplication is
 * checked rather than trusted.
 */
export const PRESCRIPTION_STATUSES: ReadonlySet<string> = new Set(['active', 'completed', 'cancelled'])

/** Route of administration — CLOSED vocabulary, mirroring `MedicationRoute`. See the note above. */
export const MEDICATION_ROUTES: ReadonlySet<string> = new Set([
  'oral',
  'iv',
  'im',
  'sc',
  'intradermal',
  'cutaneous',
  'ophthalmic',
  'otic',
  'nasal',
  'rectal',
  'vaginal',
  'inhaled',
  'sublingual',
  'other',
])

/** What a structured dose is counted in — CLOSED vocabulary, mirroring `DoseUnit`. */
export const DOSE_UNITS: ReadonlySet<string> = new Set(['unit', 'mg', 'mL'])

/**
 * A line's structured dose, when present, is whole: an amount above zero, a unit from the list, and
 * a whole number of takes a day from 1 to 24. A part missing would let the dose barrier count a
 * daily dose from half a posology.
 */
function structuredDoseViolation(v: unknown, path: string): PayloadViolation | null {
  if (v === undefined) return null
  if (!isPlainObject(v)) return violation(path, 'invariant.invalid_type')
  const { amount, unit, timesPerDay } = v
  if (typeof amount !== 'number') return violation(`${path}.amount`, 'invariant.invalid_type')
  if (!Number.isFinite(amount) || amount <= 0)
    return violation(`${path}.amount`, 'invariant.out_of_range')
  if (typeof unit !== 'string') return violation(`${path}.unit`, 'invariant.invalid_type')
  if (!DOSE_UNITS.has(unit)) return violation(`${path}.unit`, 'invariant.unknown_value')
  if (typeof timesPerDay !== 'number') return violation(`${path}.timesPerDay`, 'invariant.invalid_type')
  if (!Number.isInteger(timesPerDay) || timesPerDay < 1 || timesPerDay > 24) {
    return violation(`${path}.timesPerDay`, 'invariant.out_of_range')
  }
  return null
}

/**
 * One prescribed medication line.
 *
 * `label` + `dosage` non-blank is the SAME bar as `isPrescribableLine`
 * (`@kenelafia/domain/prescription`) — the client's own definition of a line that may be prescribed.
 * The equivalence is asserted BEHAVIOURALLY (over a shared sample set, not by reading both sources)
 * in the domain contract test.
 *
 * Everything else is the documented domain of an entered field: a duration is a whole number of days
 * ≥ 1, a quantity to dispense is > 0, an already-dispensed quantity is ≥ 0. No value is DERIVED and
 * no clinical range is asserted — see the §7 block in this file's header.
 */
function medicationLineViolation(line: unknown, path: string): PayloadViolation | null {
  if (!isPlainObject(line)) return violation(path, 'invariant.invalid_type')
  return firstOf([
    () => blankIfPresent(line, 'label', `${path}.label`),
    () => blankIfPresent(line, 'dosage', `${path}.dosage`),
    () => vocabularyIfPresent(line, 'route', `${path}.route`, MEDICATION_ROUTES),
    () => numberIfPresent(line, 'durationDays', `${path}.durationDays`, { min: 1, integer: true }),
    // A prescribed quantity of 0 is not a prescription; `remainingQuantity` already treats `<= 0` as
    // "no cap was prescribed", so storing 0 would silently mean something the prescriber did not say.
    () => numberIfPresent(line, 'quantity', `${path}.quantity`, { min: 1 }),
    () => numberIfPresent(line, 'dispensedQuantity', `${path}.dispensedQuantity`, { min: 0 }),
    () => blankIfPresent(line, 'asNeededReason', `${path}.asNeededReason`),
    () => structuredDoseViolation(line.dose, `${path}.dose`),
  ])
}

function prescriptionViolation(patch: Record<string, unknown>): PayloadViolation | null {
  const head = firstOf([
    () => uuidIfPresent(patch, 'patientId', 'patientId'),
    () => uuidIfPresent(patch, 'prescriberId', 'prescriberId'),
    () => instantIfPresent(patch, 'prescribedAt', 'prescribedAt'),
    () => vocabularyIfPresent(patch, 'status', 'status', PRESCRIPTION_STATUSES),
  ])
  if (head) return head

  const lines = patch.lines
  if (lines === undefined) return null
  if (!Array.isArray(lines)) return violation('lines', 'invariant.invalid_type')
  for (let i = 0; i < lines.length; i++) {
    const v = medicationLineViolation(lines[i], `lines[${i}]`)
    if (v) return v
  }
  return null
}

export const INVOICE_STATUSES: ReadonlySet<string> = new Set(['issued', 'void'])

export const PAYMENT_METHODS: ReadonlySet<string> = new Set([
  'cash',
  'mobile-money',
  'card',
  'bank-transfer',
  'insurance-tp',
  'waiver',
])

export const PAYMENT_DIRECTIONS: ReadonlySet<string> = new Set(['in', 'reversal'])

export const STOCK_MOVEMENT_TYPES: ReadonlySet<string> = new Set(['in', 'out', 'adjustment', 'dispense'])

/** Present and a finite integer, optionally excluding zero (stock `delta`). */
function integerIfPresent(
  patch: Record<string, unknown>,
  key: string,
  path: string,
  opts: { nonzero?: boolean } = {},
): PayloadViolation | null {
  const v = patch[key]
  if (v === undefined) return null
  if (typeof v !== 'number') return violation(path, 'invariant.invalid_type')
  if (!Number.isFinite(v) || !Number.isInteger(v)) return violation(path, 'invariant.out_of_range')
  if (opts.nonzero && v === 0) return violation(path, 'invariant.out_of_range')
  return null
}

/** Calendar day `YYYY-MM-DD` when present — the cash closing's business day. */
const BUSINESS_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function businessDateIfPresent(
  patch: Record<string, unknown>,
  key: string,
  path: string,
): PayloadViolation | null {
  const v = patch[key]
  if (v === undefined) return null
  if (typeof v !== 'string') return violation(path, 'invariant.invalid_type')
  if (!BUSINESS_DATE_RE.test(v)) return violation(path, 'invariant.invalid_date')
  return null
}

/** A real calendar day `YYYY-MM-DD` when present: the shape alone would let a 30 February in. */
function calendarDayIfPresent(
  patch: Record<string, unknown>,
  key: string,
  path: string,
): PayloadViolation | null {
  const v = patch[key]
  if (v === undefined) return null
  if (typeof v !== 'string') return violation(path, 'invariant.invalid_type')
  return isIsoDate(v) ? null : violation(path, 'invariant.invalid_date')
}

function invoiceLineViolation(line: unknown, path: string): PayloadViolation | null {
  if (!isPlainObject(line)) return violation(path, 'invariant.invalid_type')
  return firstOf([
    () => blankIfPresent(line, 'label', `${path}.label`),
    () => numberIfPresent(line, 'unitPriceXof', `${path}.unitPriceXof`, { min: 0, integer: true }),
    () => numberIfPresent(line, 'quantity', `${path}.quantity`, { min: 1, integer: true }),
  ])
}

function invoiceViolation(patch: Record<string, unknown>): PayloadViolation | null {
  const head = firstOf([
    () => uuidIfPresent(patch, 'patientId', 'patientId'),
    () => vocabularyIfPresent(patch, 'status', 'status', INVOICE_STATUSES),
    () => instantIfPresent(patch, 'issuedAt', 'issuedAt'),
    () => blankIfPresent(patch, 'readableId', 'readableId'),
  ])
  if (head) return head
  // A void transition must carry a non-blank motif in the same patch. Field-wise `{ status: 'void' }`
  // alone is incoherent audit data — refuse it.
  if (patch.status === 'void') {
    const reason = patch.voidReason
    if (typeof reason !== 'string' || reason.trim().length === 0) {
      return violation('voidReason', 'invariant.blank')
    }
  }
  const lines = patch.lines
  if (lines === undefined) return null
  if (!Array.isArray(lines)) return violation('lines', 'invariant.invalid_type')
  for (let i = 0; i < lines.length; i++) {
    const v = invoiceLineViolation(lines[i], `lines[${i}]`)
    if (v) return v
  }
  return null
}

function paymentViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return firstOf([
    () => uuidIfPresent(patch, 'invoiceId', 'invoiceId'),
    () => uuidIfPresent(patch, 'patientId', 'patientId'),
    () => vocabularyIfPresent(patch, 'method', 'method', PAYMENT_METHODS),
    () => vocabularyIfPresent(patch, 'direction', 'direction', PAYMENT_DIRECTIONS),
    () => numberIfPresent(patch, 'amountXof', 'amountXof', { min: 1, integer: true }),
    () => instantIfPresent(patch, 'receivedAt', 'receivedAt'),
    () => uuidIfPresent(patch, 'reversalOf', 'reversalOf'),
    () => blankIfPresent(patch, 'receiptNo', 'receiptNo'),
  ])
}

function cashClosingCountViolation(line: unknown, path: string): PayloadViolation | null {
  if (!isPlainObject(line)) return violation(path, 'invariant.invalid_type')
  return firstOf([
    () => vocabularyIfPresent(line, 'method', `${path}.method`, PAYMENT_METHODS),
    // Expected net may be negative after reversals; counted drawer amount is ≥ 0.
    () => integerIfPresent(line, 'expectedXof', `${path}.expectedXof`),
    () => numberIfPresent(line, 'countedXof', `${path}.countedXof`, { min: 0, integer: true }),
  ])
}

/**
 * Daily cash closing. Structure only: a blank series, a malformed day, or a non-integer
 * count is incoherent financial audit data. Variance-without-reason is presence-conditional — when
 * `counts` show a gap and `varianceReason` is present, it must be non-blank.
 */
function cashClosingViolation(patch: Record<string, unknown>): PayloadViolation | null {
  const head = firstOf([
    () => businessDateIfPresent(patch, 'businessDate', 'businessDate'),
    () => blankIfPresent(patch, 'stationSeries', 'stationSeries'),
    () => instantIfPresent(patch, 'closedAt', 'closedAt'),
    () => blankIfPresent(patch, 'varianceReason', 'varianceReason'),
  ])
  if (head) return head
  const counts = patch.counts
  if (counts === undefined) return null
  if (!Array.isArray(counts)) return violation('counts', 'invariant.invalid_type')
  for (let i = 0; i < counts.length; i++) {
    const v = cashClosingCountViolation(counts[i], `counts[${i}]`)
    if (v) return v
  }
  return null
}

function stockMovementViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return firstOf([
    () => uuidIfPresent(patch, 'stockItemId', 'stockItemId'),
    () => vocabularyIfPresent(patch, 'type', 'type', STOCK_MOVEMENT_TYPES),
    () => integerIfPresent(patch, 'delta', 'delta', { nonzero: true }),
    () => instantIfPresent(patch, 'at', 'at'),
    () => uuidIfPresent(patch, 'patientId', 'patientId'),
  ])
}

function tariffViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return firstOf([
    () => blankIfPresent(patch, 'code', 'code'),
    () => numberIfPresent(patch, 'priceXof', 'priceXof', { min: 0, integer: true }),
  ])
}

function stockItemViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return firstOf([
    () => blankIfPresent(patch, 'label', 'label'),
    () => blankIfPresent(patch, 'unit', 'unit'),
  ])
}

const MOTIVE_AUDIENCES: ReadonlySet<string> = new Set(['public', 'returning', 'staff'])

/** Present and a boolean. */
function booleanIfPresent(
  patch: Record<string, unknown>,
  key: string,
  path: string,
): PayloadViolation | null {
  const v = patch[key]
  if (v === undefined) return null
  return typeof v === 'boolean' ? null : violation(path, 'invariant.invalid_type')
}

/** Present and an array of non-empty strings. */
function stringListIfPresent(
  patch: Record<string, unknown>,
  key: string,
  path: string,
): PayloadViolation | null {
  const v = patch[key]
  if (v === undefined) return null
  if (!Array.isArray(v) || !v.every((item) => typeof item === 'string' && item.length > 0)) {
    return violation(path, 'invariant.invalid_type')
  }
  return null
}

/**
 * A visit motive: a label, a duration the slot engine can place (5 to 240 minutes, by 5)
 * and a known audience. The server answers the public page from these rows; a duration of 0 or a
 * fractional one would offer nonsense to patients.
 */
function visitMotiveViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return firstOf([
    () => blankIfPresent(patch, 'label', 'label'),
    () =>
      numberIfPresent(patch, 'durationMinutes', 'durationMinutes', {
        min: MOTIVE_MIN_MINUTES,
        integer: true,
      }),
    () =>
      typeof patch.durationMinutes === 'number' &&
      (patch.durationMinutes > MOTIVE_MAX_MINUTES || patch.durationMinutes % 5 !== 0)
        ? violation('durationMinutes', 'invariant.out_of_range')
        : null,
    () => vocabularyIfPresent(patch, 'audience', 'audience', MOTIVE_AUDIENCES),
    () => stringListIfPresent(patch, 'practitionerIds', 'practitionerIds'),
    () => numberIfPresent(patch, 'sortOrder', 'sortOrder', { min: 0, integer: true }),
    () => booleanIfPresent(patch, 'active', 'active'),
    () => booleanIfPresent(patch, 'sensitive', 'sensitive'),
  ])
}

/** A clinician's agenda: a known grid step and weekly ranges that open before they close. */
function practitionerAgendaViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return firstOf([
    () => blankIfPresent(patch, 'practitionerId', 'practitionerId'),
    () =>
      patch.stepMinutes !== undefined &&
      !(AGENDA_STEPS as readonly unknown[]).includes(patch.stepMinutes)
        ? violation('stepMinutes', 'invariant.out_of_range')
        : null,
    () =>
      patch.weekly !== undefined && !isValidWeekly(patch.weekly)
        ? violation('weekly', 'invariant.invalid_type')
        : null,
    () => booleanIfPresent(patch, 'onlineBookable', 'onlineBookable'),
    () => booleanIfPresent(patch, 'acceptsNewPatients', 'acceptsNewPatients'),
    () => stringListIfPresent(patch, 'languages', 'languages'),
  ])
}

/** A prescription template: a name, medication lines as a prescription's, two flags. */
function prescriptionTemplateViolation(patch: Record<string, unknown>): PayloadViolation | null {
  const head = firstOf([
    () => blankIfPresent(patch, 'name', 'name'),
    () => blankIfPresent(patch, 'ownerId', 'ownerId'),
    () => booleanIfPresent(patch, 'shared', 'shared'),
    () => booleanIfPresent(patch, 'active', 'active'),
  ])
  if (head) return head
  const lines = patch.lines
  if (lines === undefined) return null
  if (!Array.isArray(lines)) return violation('lines', 'invariant.invalid_type')
  for (let i = 0; i < lines.length; i++) {
    const v = medicationLineViolation(lines[i], `lines[${i}]`)
    if (v) return v
  }
  return null
}

/** Checks the CONTENT of one entity kind's patch. `null` = nothing refused. */
type PayloadInvariant = (patch: Record<string, unknown>) => PayloadViolation | null

/**
 * Structural FK / vocabulary checks shared by chart kinds that hang off a patient. No clinical
 * ranges — §7 — only refuse nonsense that would hydrate every workstation as a broken chart row.
 */
function patientAnchoredViolation(
  patch: Record<string, unknown>,
  extras: readonly (() => PayloadViolation | null)[] = [],
): PayloadViolation | null {
  return firstOf([() => uuidIfPresent(patch, 'patientId', 'patientId'), ...extras])
}

const PATIENT_GENDERS: ReadonlySet<string> = new Set(['male', 'female', 'other', 'unknown'])
const ENCOUNTER_STATUSES: ReadonlySet<string> = new Set(['in-progress', 'finished', 'cancelled'])
const OBSERVATION_STATUSES: ReadonlySet<string> = new Set([
  'preliminary',
  'final',
  'amended',
  'corrected',
  'entered-in-error',
])
const ALLERGY_CLINICAL: ReadonlySet<string> = new Set(['active', 'inactive', 'resolved'])
const ALLERGY_VERIFICATION: ReadonlySet<string> = new Set(['confirmed', 'unconfirmed', 'refuted'])
const ALLERGY_CATEGORIES: ReadonlySet<string> = new Set([
  'medication',
  'food',
  'environment',
  'biologic',
  'other',
])
const IMMUNIZATION_STATUSES: ReadonlySet<string> = new Set(['completed', 'entered-in-error', 'not-done'])
export const MEDICATION_STATEMENT_SOURCES: ReadonlySet<string> = new Set([
  'self-medication',
  'traditional',
  'other-prescriber',
])
export const MEDICATION_STATEMENT_STATUSES: ReadonlySet<string> = new Set([
  'active',
  'stopped',
  'entered-in-error',
])
const CONDITION_CLINICAL: ReadonlySet<string> = new Set([
  'active',
  'recurrence',
  'remission',
  'resolved',
  'inactive',
])
const PREGNANCY_STATUSES: ReadonlySet<string> = new Set(['ongoing', 'completed', 'aborted', 'unknown'])
const DELIVERY_STATUSES: ReadonlySet<string> = new Set(['in-labor', 'completed'])

function patientViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return firstOf([
    () => blankIfPresent(patch, 'readableId', 'readableId'),
    () => blankIfPresent(patch, 'family', 'family'),
    () => vocabularyIfPresent(patch, 'gender', 'gender', PATIENT_GENDERS),
  ])
}

function encounterViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => vocabularyIfPresent(patch, 'status', 'status', ENCOUNTER_STATUSES),
    () => instantIfPresent(patch, 'periodStart', 'periodStart'),
    // The read gate honours only a boolean `true`: any other shape would store a visit its
    // clinician believes protected while every reader still opens it.
    () => booleanIfPresent(patch, 'sensitive', 'sensitive'),
  ])
}

function observationViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => uuidIfPresent(patch, 'encounterId', 'encounterId'),
    () => vocabularyIfPresent(patch, 'status', 'status', OBSERVATION_STATUSES),
    () => instantIfPresent(patch, 'effectiveDateTime', 'effectiveDateTime'),
  ])
}

function allergyViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => blankIfPresent(patch, 'allergenCode', 'allergenCode'),
    () => blankIfPresent(patch, 'allergenLabel', 'allergenLabel'),
    () => vocabularyIfPresent(patch, 'category', 'category', ALLERGY_CATEGORIES),
    () => vocabularyIfPresent(patch, 'clinicalStatus', 'clinicalStatus', ALLERGY_CLINICAL),
    () => vocabularyIfPresent(patch, 'verificationStatus', 'verificationStatus', ALLERGY_VERIFICATION),
  ])
}

function immunizationViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => vocabularyIfPresent(patch, 'status', 'status', IMMUNIZATION_STATUSES),
  ])
}

function medicationStatementViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => vocabularyIfPresent(patch, 'status', 'status', MEDICATION_STATEMENT_STATUSES),
    () => vocabularyIfPresent(patch, 'source', 'source', MEDICATION_STATEMENT_SOURCES),
    () => blankIfPresent(patch, 'label', 'label'),
    () => instantIfPresent(patch, 'recordedAt', 'recordedAt'),
  ])
}

function conditionViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => vocabularyIfPresent(patch, 'clinicalStatus', 'clinicalStatus', CONDITION_CLINICAL),
    () => blankIfPresent(patch, 'code', 'code'),
    () => blankIfPresent(patch, 'label', 'label'),
  ])
}

function pregnancyViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => vocabularyIfPresent(patch, 'status', 'status', PREGNANCY_STATUSES),
  ])
}

function deliveryViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => vocabularyIfPresent(patch, 'status', 'status', DELIVERY_STATUSES),
  ])
}

const APPOINTMENT_STATUSES: ReadonlySet<string> = new Set([
  'booked',
  'checked-in',
  'completed',
  'cancelled',
  'no-show',
])
const APPOINTMENT_ORIGINS: ReadonlySet<string> = new Set(['desk', 'online', 'account'])
const ATTACHMENT_CATEGORIES: ReadonlySet<string> = new Set([
  'lab-result',
  'imaging',
  'referral',
  'clinical-photo',
  'id-document',
  'consent-form',
  'other',
])
const ATTACHMENT_UPLOAD_STATUSES: ReadonlySet<string> = new Set([
  'local-only',
  'pending-upload',
  'uploading',
  'synced',
  'pending-download',
  'error',
])
const IMAGING_MODALITIES: ReadonlySet<string> = new Set([
  'radiography',
  'ultrasound',
  'ct-scan',
  'mri',
  'mammography',
  'other',
])
const IMAGING_ORDER_STATUSES: ReadonlySet<string> = new Set([
  'requested',
  'acquired',
  'reported',
  'cancelled',
])
const CONSENT_PURPOSES: ReadonlySet<string> = new Set([
  'care',
  'quality',
  'research',
  'data-sharing',
  'secondary-reuse',
  'sms-reminders',
])
const CONSENT_DECISIONS: ReadonlySet<string> = new Set(['permit', 'deny'])
const PROCEDURE_STATUSES: ReadonlySet<string> = new Set(['completed'])
const PROCEDURE_CATEGORIES: ReadonlySet<string> = new Set([
  'nursing',
  'minor-surgery',
  'surgery',
  'obstetric',
  'diagnostic',
  'emergency',
  'other',
])
const PROCEDURE_LATERALITIES: ReadonlySet<string> = new Set(['left', 'right', 'bilateral'])
const CLINICAL_REPORT_STATUSES: ReadonlySet<string> = new Set(['draft', 'final'])
const CLINICAL_REPORT_PURPOSES: ReadonlySet<string> = new Set([
  'consultation',
  'referral',
  'counter-referral',
])
const CERTIFICATE_TEMPLATE_IDS: ReadonlySet<string> = new Set(['sick-leave', 'attendance', 'fitness'])
const CERTIFICATE_STATUSES: ReadonlySet<string> = new Set(['draft', 'issued'])

/** Every permission any role can hold — grant/revoke lists must stay inside this closed set. */
const KNOWN_PERMISSIONS: ReadonlySet<string> = new Set(
  Object.values(ROLE_PERMISSIONS).flatMap((perms) => [...perms]),
)

function permissionListIfPresent(
  patch: Record<string, unknown>,
  key: string,
  path: string,
): PayloadViolation | null {
  const v = patch[key]
  if (v === undefined) return null
  if (!Array.isArray(v)) return violation(path, 'invariant.invalid_type')
  const list = v as unknown[]
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    if (typeof item !== 'string' || item.trim().length === 0) {
      return violation(`${path}[${i}]`, 'invariant.invalid_type')
    }
    if (!KNOWN_PERMISSIONS.has(item)) return violation(`${path}[${i}]`, 'invariant.unknown_value')
  }
  return null
}

function roleIfPresent(
  patch: Record<string, unknown>,
  key: string,
  path: string,
): PayloadViolation | null {
  const v = patch[key]
  if (v === undefined) return null
  if (typeof v !== 'string') return violation(path, 'invariant.invalid_type')
  return isRole(v) ? null : violation(path, 'invariant.unknown_value')
}

function appointmentViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => uuidIfPresent(patch, 'practitionerId', 'practitionerId'),
    () => blankIfPresent(patch, 'programId', 'programId'),
    () => instantIfPresent(patch, 'scheduledStart', 'scheduledStart'),
    () => instantIfPresent(patch, 'scheduledEnd', 'scheduledEnd'),
    () => vocabularyIfPresent(patch, 'status', 'status', APPOINTMENT_STATUSES),
    () => vocabularyIfPresent(patch, 'origin', 'origin', APPOINTMENT_ORIGINS),
    () => uuidIfPresent(patch, 'encounterId', 'encounterId'),
    () => instantIfPresent(patch, 'checkedInAt', 'checkedInAt'),
  ])
}

function attachmentViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => uuidIfPresent(patch, 'encounterId', 'encounterId'),
    () => blankIfPresent(patch, 'title', 'title'),
    () => vocabularyIfPresent(patch, 'category', 'category', ATTACHMENT_CATEGORIES),
    () => blankIfPresent(patch, 'contentType', 'contentType'),
    () => numberIfPresent(patch, 'size', 'size', { min: 0, integer: true }),
    () => blankIfPresent(patch, 'sha256', 'sha256'),
    () => vocabularyIfPresent(patch, 'uploadStatus', 'uploadStatus', ATTACHMENT_UPLOAD_STATUSES),
  ])
}

/**
 * A signed result's reading: who (a UUID, a name), when, and which signed version. Every part is
 * required: a reading that does not name the version it read cannot tell a re-signed result apart.
 */
function acknowledgementViolation(v: unknown, path: string): PayloadViolation | null {
  if (v === undefined) return null
  if (!isPlainObject(v)) return violation(path, 'invariant.invalid_type')
  for (const key of ['userId', 'userName', 'at', 'contentHash']) {
    if (v[key] === undefined) return violation(`${path}.${key}`, 'invariant.blank')
  }
  return firstOf([
    () => uuidIfPresent(v, 'userId', `${path}.userId`),
    () => blankIfPresent(v, 'userName', `${path}.userName`),
    () => instantIfPresent(v, 'at', `${path}.at`),
    () => blankIfPresent(v, 'contentHash', `${path}.contentHash`),
  ])
}

function imagingOrderViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => instantIfPresent(patch, 'orderedAt', 'orderedAt'),
    () => vocabularyIfPresent(patch, 'status', 'status', IMAGING_ORDER_STATUSES),
    () => vocabularyIfPresent(patch, 'modality', 'modality', IMAGING_MODALITIES),
    () => blankIfPresent(patch, 'indication', 'indication'),
    () => uuidIfPresent(patch, 'practitionerId', 'practitionerId'),
    () => uuidIfPresent(patch, 'encounterId', 'encounterId'),
    () => acknowledgementViolation(patch.reportAcknowledgement, 'reportAcknowledgement'),
  ])
}

function consentViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => vocabularyIfPresent(patch, 'purpose', 'purpose', CONSENT_PURPOSES),
    () => vocabularyIfPresent(patch, 'decision', 'decision', CONSENT_DECISIONS),
    () => instantIfPresent(patch, 'effectiveDate', 'effectiveDate'),
    () => uuidIfPresent(patch, 'supersedes', 'supersedes'),
  ])
}

function procedureViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => vocabularyIfPresent(patch, 'status', 'status', PROCEDURE_STATUSES),
    () => instantIfPresent(patch, 'performedAt', 'performedAt'),
    () => uuidIfPresent(patch, 'encounterId', 'encounterId'),
    () => blankIfPresent(patch, 'code', 'code'),
    () => blankIfPresent(patch, 'label', 'label'),
    () => vocabularyIfPresent(patch, 'category', 'category', PROCEDURE_CATEGORIES),
    () => vocabularyIfPresent(patch, 'laterality', 'laterality', PROCEDURE_LATERALITIES),
    () => uuidIfPresent(patch, 'performerId', 'performerId'),
  ])
}

function clinicalReportViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => uuidIfPresent(patch, 'encounterId', 'encounterId'),
    () => uuidIfPresent(patch, 'authorId', 'authorId'),
    () => blankIfPresent(patch, 'authorName', 'authorName'),
    () => blankIfPresent(patch, 'title', 'title'),
    () => blankIfPresent(patch, 'narrative', 'narrative'),
    () => vocabularyIfPresent(patch, 'status', 'status', CLINICAL_REPORT_STATUSES),
    () => vocabularyIfPresent(patch, 'purpose', 'purpose', CLINICAL_REPORT_PURPOSES),
    () => blankIfPresent(patch, 'recipient', 'recipient'),
    () => uuidIfPresent(patch, 'coSignedBy', 'coSignedBy'),
    () => instantIfPresent(patch, 'finalizedAt', 'finalizedAt'),
    () => uuidIfPresent(patch, 'supersedes', 'supersedes'),
  ])
}

function medicalCertificateViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => uuidIfPresent(patch, 'encounterId', 'encounterId'),
    () => vocabularyIfPresent(patch, 'templateId', 'templateId', CERTIFICATE_TEMPLATE_IDS),
    () => uuidIfPresent(patch, 'authorId', 'authorId'),
    () => blankIfPresent(patch, 'authorName', 'authorName'),
    () => vocabularyIfPresent(patch, 'status', 'status', CERTIFICATE_STATUSES),
    () => instantIfPresent(patch, 'issuedAt', 'issuedAt'),
    () =>
      patch.fields !== undefined && !isPlainObject(patch.fields)
        ? violation('fields', 'invariant.invalid_type')
        : null,
  ])
}

function userViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return firstOf([
    () => blankIfPresent(patch, 'name', 'name'),
    () => blankIfPresent(patch, 'username', 'username'),
    () => roleIfPresent(patch, 'role', 'role'),
    () =>
      patch.accessEndsOn === null ? null : calendarDayIfPresent(patch, 'accessEndsOn', 'accessEndsOn'),
    () =>
      patch.professionalNumber === null
        ? null
        : blankIfPresent(patch, 'professionalNumber', 'professionalNumber'),
  ])
}

function userPolicyViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return firstOf([
    () => uuidIfPresent(patch, 'userId', 'userId'),
    () => permissionListIfPresent(patch, 'grant', 'grant'),
    () => permissionListIfPresent(patch, 'revoke', 'revoke'),
  ])
}

const WAITLIST_STATUSES: ReadonlySet<string> = new Set(['waiting', 'booked'])
const UNAVAILABILITY_REASONS: ReadonlySet<string> = new Set(['leave', 'on-call', 'training', 'other'])
const CONTACT_CHANNELS: ReadonlySet<string> = new Set([
  'phone',
  'sms',
  'home-visit',
  'community-worker',
  'other',
])
const CONTACT_OUTCOMES: ReadonlySet<string> = new Set([
  'reached',
  'no-answer',
  'wrong-number',
  'message-left',
  'refused',
  'other',
])
const UNCODED_TERM_STATES: ReadonlySet<string> = new Set(['proposed', 'mapped', 'rejected'])
const FORM_RESPONSE_STATUSES: ReadonlySet<string> = new Set(['in-progress', 'completed'])
const FORM_DEFINITION_STATUSES: ReadonlySet<string> = new Set(['draft', 'active', 'retired'])

function waitlistEntryViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => blankIfPresent(patch, 'programId', 'programId'),
    () => vocabularyIfPresent(patch, 'status', 'status', WAITLIST_STATUSES),
    () => uuidIfPresent(patch, 'practitionerId', 'practitionerId'),
    () => uuidIfPresent(patch, 'bookedAppointmentId', 'bookedAppointmentId'),
  ])
}

function practitionerUnavailabilityViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return firstOf([
    () => uuidIfPresent(patch, 'practitionerId', 'practitionerId'),
    () => instantIfPresent(patch, 'start', 'start'),
    () => instantIfPresent(patch, 'end', 'end'),
    () => vocabularyIfPresent(patch, 'reason', 'reason', UNAVAILABILITY_REASONS),
  ])
}

function contactAttemptViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => blankIfPresent(patch, 'dueCode', 'dueCode'),
    () => vocabularyIfPresent(patch, 'channel', 'channel', CONTACT_CHANNELS),
    () => vocabularyIfPresent(patch, 'outcome', 'outcome', CONTACT_OUTCOMES),
    () => instantIfPresent(patch, 'at', 'at'),
  ])
}

function programEnrollmentViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => blankIfPresent(patch, 'programId', 'programId'),
    () => businessDateIfPresent(patch, 'enrolledAt', 'enrolledAt'),
    () => businessDateIfPresent(patch, 'exitedAt', 'exitedAt'),
    () => uuidIfPresent(patch, 'subjectId', 'subjectId'),
  ])
}

function programStateTransitionViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => uuidIfPresent(patch, 'enrollmentId', 'enrollmentId'),
    () => blankIfPresent(patch, 'workflowCode', 'workflowCode'),
    () => blankIfPresent(patch, 'stateCode', 'stateCode'),
    () => instantIfPresent(patch, 'effectiveAt', 'effectiveAt'),
    () => uuidIfPresent(patch, 'encounterId', 'encounterId'),
  ])
}

function uncodedTermViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => uuidIfPresent(patch, 'encounterId', 'encounterId'),
    () => uuidIfPresent(patch, 'obsId', 'obsId'),
    () => instantIfPresent(patch, 'effectiveDateTime', 'effectiveDateTime'),
    () => vocabularyIfPresent(patch, 'state', 'state', UNCODED_TERM_STATES),
  ])
}

function formResponseViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return patientAnchoredViolation(patch, [
    () => uuidIfPresent(patch, 'encounterId', 'encounterId'),
    () => uuidIfPresent(patch, 'pregnancyId', 'pregnancyId'),
    () => blankIfPresent(patch, 'formCode', 'formCode'),
    () => blankIfPresent(patch, 'formVersion', 'formVersion'),
    () => vocabularyIfPresent(patch, 'status', 'status', FORM_RESPONSE_STATUSES),
    () =>
      patch.answers !== undefined && !isPlainObject(patch.answers)
        ? violation('answers', 'invariant.invalid_type')
        : null,
  ])
}

function formDefinitionViolation(patch: Record<string, unknown>): PayloadViolation | null {
  return firstOf([
    () => blankIfPresent(patch, 'code', 'code'),
    () => blankIfPresent(patch, 'formVersion', 'formVersion'),
    () => vocabularyIfPresent(patch, 'status', 'status', FORM_DEFINITION_STATUSES),
    () =>
      patch.definition !== undefined && !isPlainObject(patch.definition)
        ? violation('definition', 'invariant.invalid_type')
        : null,
  ])
}

/**
 * Per-kind content invariants — `null` means **none declared yet**, not "anything goes".
 *
 * A `Record` over `EntityKind` rather than a partial map, so adding an entity kind FAILS TO COMPILE
 * until someone decides what its payload must satisfy. `null` is that decision written down; it is
 * not the default you get by forgetting. Every kind still passes the envelope validation in
 * ./validation.ts and the RBAC / privileged-field gates in ./rbac.ts.
 *
 * Chart kinds below refuse structurally incoherent FKs and closed vocabularies only — no clinical
 * thresholds (§7). Extending the map is a small, local act — that is the point of the shape.
 */
const PAYLOAD_INVARIANTS: Record<EntityKind, PayloadInvariant | null> = {
  Prescription: prescriptionViolation,
  Invoice: invoiceViolation,
  Payment: paymentViolation,
  StockMovement: stockMovementViolation,
  Tariff: tariffViolation,
  StockItem: stockItemViolation,
  CashClosing: cashClosingViolation,

  Patient: patientViolation,
  Pregnancy: pregnancyViolation,
  Encounter: encounterViolation,
  Observation: observationViolation,
  AllergyIntolerance: allergyViolation,
  Immunization: immunizationViolation,
  MedicationStatement: medicationStatementViolation,
  Delivery: deliveryViolation,
  Condition: conditionViolation,

  Consent: consentViolation,
  Appointment: appointmentViolation,
  ImagingOrder: imagingOrderViolation,
  User: userViolation,
  UserPolicy: userPolicyViolation,
  ClinicalReport: clinicalReportViolation,
  MedicalCertificate: medicalCertificateViolation,
  Attachment: attachmentViolation,
  Procedure: procedureViolation,
  FormDefinition: formDefinitionViolation,
  FormResponse: formResponseViolation,
  ProgramEnrollment: programEnrollmentViolation,
  ProgramStateTransition: programStateTransitionViolation,
  UncodedTerm: uncodedTermViolation,
  ContactAttempt: contactAttemptViolation,
  PractitionerUnavailability: practitionerUnavailabilityViolation,
  WaitlistEntry: waitlistEntryViolation,
  VisitMotive: visitMotiveViolation,
  PractitionerAgenda: practitionerAgendaViolation,
  PrescriptionTemplate: prescriptionTemplateViolation,

  // Debug-only workstation telemetry — no clinical vocabulary to pin here.
  DebugRecord: null,
}

/**
 * The content violation this change carries, or `null` when its payload is coherent.
 *
 * Two layers, in order:
 *
 *  1. **Universal** — `patch.kind`, when present, must equal the change's own `entityType`. Every
 *     entity carries `kind` as its discriminant (`SYNC_META_KEYS`), and the two names are 1:1 across
 *     all 37 kinds. A change routed as an `Observation` whose payload says `kind: 'Prescription'` is
 *     type confusion: it is stored under one taxonomy and read back under another by anything that
 *     trusts the discriminant — `hydrate` on every workstation, and the warehouse extraction feed.
 *     Costs one comparison and applies to every kind, declared or not.
 *  2. **Per kind** — {@link PAYLOAD_INVARIANTS}.
 *
 * A `delete` carries a tombstone, not content, so content checks are skipped: its patch legitimately
 * holds only `del`/`deletedAt`/`deletedBy`. The `kind` check still runs — a tombstone routed at the
 * wrong taxonomy is still wrong.
 *
 * PURE and side-effect free: the server calls it as a fail-closed push gate, and the client can call
 * it before queueing so a bug is caught on the workstation that made it instead of arriving as a
 * parked change an operator has to triage.
 */
export function payloadInvariantViolation(change: WireChange): PayloadViolation | null {
  const patch = change.patch as Record<string, unknown> | undefined
  if (!isPlainObject(patch)) return null // envelope validation already owns this

  if (patch.kind !== undefined && patch.kind !== change.entityType) {
    return violation('kind', 'invariant.kind_mismatch')
  }

  if (change.op === 'delete') return null

  const invariant = PAYLOAD_INVARIANTS[change.entityType]
  return invariant ? invariant(patch) : null
}
