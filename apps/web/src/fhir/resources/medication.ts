import type {
  MedicationLine,
  MedicationStatement,
  Prescription,
  PrescriptionStatus,
  StockMovement,
} from '@kenelafia/domain/entities'
import { EXTENSION, EXTERNAL_SYSTEM, CODE_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import type { FhirCodeableConcept, FhirCoding, FhirExtension, FhirResource } from './types'
import { meta, ref, routeCodeableConcept, syncExtensions } from './common'

// ─────────────────────────────────────────────────────────────────────────────
// Prescription → FHIR MedicationRequest (frontier). One MedicationRequest per prescribed line.
// ⛔ §7: carries only the ENTERED posology (dosageInstruction.text); no dosing rule is emitted.
// ─────────────────────────────────────────────────────────────────────────────

/** FHIR `MedicationRequest.status` from our internal prescription status (invertible 1:1). */
export function prescriptionStatusToFhir(
  s: PrescriptionStatus,
  superseded = false,
): 'active' | 'completed' | 'cancelled' | 'stopped' {
  // A revision replaced it: the stored row stays `active` on purpose (the chain lives on the
  // successor), so without this a receiver would hold two running orders for one treatment. FHIR's
  // `stopped` is "actions implied by the prescription are to be permanently halted".
  if (superseded && s === 'active') return 'stopped'
  return s === 'active' ? 'active' : s === 'completed' ? 'completed' : 'cancelled'
}

/** `medicationCodeableConcept`: local catalog coding (if any) + the prescribed label as text. */
function medicationConcept(line: MedicationLine): FhirCodeableConcept {
  const coding: FhirCoding[] = []
  if (line.code) {
    coding.push({ system: CODE_SYSTEM.medication, code: line.code, display: line.dci ?? line.label })
  }
  return { coding: coding.length ? coding : undefined, text: line.label }
}

/**
 * FHIR `Dosage` from one line — the free-text posology plus route/duration/asNeeded when present, and
 * the structured dose when the prescriber typed one: `doseAndRate` (UCUM for mg and mL, the form's
 * unit as text otherwise) and `timing.repeat` as takes per day.
 */
function dosageInstruction(line: MedicationLine): Record<string, unknown> {
  const dosage: Record<string, unknown> = { text: line.dosage }
  if (line.asNeeded) {
    if (line.asNeededReason) dosage.asNeededCodeableConcept = { text: line.asNeededReason }
    else dosage.asNeededBoolean = true
  }
  if (line.instructions) dosage.patientInstruction = line.instructions
  if (line.route) dosage.route = routeCodeableConcept(line.route)
  const repeat: Record<string, unknown> = {}
  if (typeof line.durationDays === 'number' && line.durationDays > 0) {
    repeat.boundsDuration = {
      value: line.durationDays,
      unit: 'd',
      system: EXTERNAL_SYSTEM.ucum,
      code: 'd',
    }
  }
  const dose = line.dose
  if (dose) {
    repeat.frequency = dose.timesPerDay
    repeat.period = 1
    repeat.periodUnit = 'd'
    dosage.doseAndRate = [
      {
        doseQuantity:
          dose.unit === 'unit'
            ? { value: dose.amount, unit: line.form ?? 'unit' }
            : { value: dose.amount, unit: dose.unit, system: EXTERNAL_SYSTEM.ucum, code: dose.unit },
      },
    ]
  }
  if (Object.keys(repeat).length > 0) dosage.timing = { repeat }
  return dosage
}

/**
 * Stable FHIR id shared by `MedicationRequest` and `MedicationDispense.authorizingPrescription`.
 * Idempotent PUT key: prescription UUID + zero-based line index.
 */
export function medicationRequestId(prescriptionId: string, lineIndex: number): string {
  return `${prescriptionId}-${lineIndex}`
}

/**
 * Prescription → one FHIR R4 `MedicationRequest` per line. Stable per-line id `${p.id}-${index}`
 * (idempotent PUT). `requester` references the prescriber (annotation; the Practitioner resource is
 * not emitted here). ⛔ §7: no interaction/dose logic — only the entered content is projected.
 *
 * Revision chain: a prescription a revision replaced is `stopped` (`opts.superseded`, from
 * `supersededPrescriptionIds` over the same export), and each line of the revision names the
 * replaced prescription in `priorPrescription`. R4 gives that field ONE reference while a revision
 * replaces the whole prescription, so it points at the replaced prescription's first request — the
 * link says "this order replaces that prescription", not "this line replaces that line".
 */
export function prescriptionToFhir(
  p: Prescription,
  opts: { superseded?: boolean } = {},
): FhirResource[] {
  const ext: FhirExtension[] = [
    { url: EXTENSION.hlc, valueString: p.updatedAtHlc },
    { url: EXTENSION.siteId, valueString: p.siteId },
  ]
  if (p.deletedAt) ext.push({ url: EXTENSION.tombstone, valueDateTime: p.deletedAt })
  return p.lines.map((line, i) => {
    const res: FhirResource = {
      resourceType: 'MedicationRequest',
      id: medicationRequestId(p.id, i),
      meta: meta(p),
      extension: ext,
      status: prescriptionStatusToFhir(p.status, opts.superseded === true),
      intent: 'order',
      medicationCodeableConcept: medicationConcept(line),
      subject: ref('Patient', p.patientId),
      requester: ref('Practitioner', p.prescriberId),
      authoredOn: p.prescribedAt,
      dosageInstruction: [dosageInstruction(line)],
    }
    if (p.encounterId) res.encounter = ref('Encounter', p.encounterId)
    if (p.supersedes)
      res.priorPrescription = ref('MedicationRequest', medicationRequestId(p.supersedes, 0))
    if (typeof line.quantity === 'number' && line.quantity > 0) {
      res.dispenseRequest = { quantity: { value: line.quantity } }
    }
    return res
  })
}

/**
 * Prescription-linked stock dispense → FHIR `MedicationDispense`.
 *
 * The movement journal is the SSOT for what left the shelf; `dispensedQuantity` on the line is a
 * denormalized counter. Only `type === 'dispense'` rows with a prescription link project — free
 * `out` movements are inventory, not a medication circuit act.
 *
 * Returns `null` when the row cannot satisfy the written profile's mandatory set (no patient, no
 * line index, non-dispense). Callers that already filtered still get a typed escape hatch.
 */
export function medicationDispenseToFhir(m: StockMovement, line: MedicationLine): FhirResource | null {
  if (m.type !== 'dispense') return null
  if (!m.patientId || m.prescriptionId == null || m.prescriptionLineIndex == null) return null
  const qty = Math.abs(m.delta)
  if (!Number.isFinite(qty) || qty <= 0) return null
  const res: FhirResource = {
    resourceType: 'MedicationDispense',
    id: m.id,
    meta: meta(m),
    extension: syncExtensions(m),
    status: 'completed',
    medicationCodeableConcept: medicationConcept(line),
    subject: ref('Patient', m.patientId),
    authorizingPrescription: [
      {
        reference: `MedicationRequest/${medicationRequestId(m.prescriptionId, m.prescriptionLineIndex)}`,
      },
    ],
    quantity: { value: qty },
    whenHandedOver: m.at,
  }
  if (m.batchNumber) res.lotNumber = m.batchNumber
  if (m.expiryDate) res.expirationDate = m.expiryDate
  return res
}

/**
 * External treatment → FHIR R4 `MedicationStatement`: what the patient reports taking outside this
 * facility's prescriptions, not an order. The status maps one to one; where it comes from
 * (self-medication, traditional remedy, another prescriber) is a local code in `category`, and
 * what the patient or a letter said of it is `dosage.text` and `note`.
 */
export function medicationStatementToFhir(s: MedicationStatement): FhirResource {
  const res: FhirResource = {
    resourceType: 'MedicationStatement',
    id: s.id,
    meta: meta(s),
    extension: syncExtensions(s),
    status: s.status,
    category: {
      coding: [{ system: CODE_SYSTEM.medicationStatementSource, code: s.source }],
    },
    medicationCodeableConcept: medicationConcept({
      label: s.label,
      code: s.code,
      dci: s.dci,
      dosage: s.dosage ?? '',
    }),
    subject: ref('Patient', s.patientId),
    dateAsserted: s.recordedAt,
  }
  if (s.dosage) res.dosage = [{ text: s.dosage }]
  if (s.sourceDetail) res.note = [{ text: s.sourceDetail }]
  if (s.encounterId) res.context = ref('Encounter', s.encounterId)
  return res
}
