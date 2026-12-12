/**
 * Cleartext columns a WORKSTATION keeps beside a sealed `enc` envelope — SINGLE SOURCE for client
 * and server.
 *
 * Scope: this is the WORKSTATION-DISK and PULL-WIRE policy, no longer a push/storage
 * strip. The push wire and the server store carry the FULL payload (the host is a trusted
 * processor, and the source of truth — it merges, polices and exports what it
 * stores, encrypted at rest under its own keyring). What still goes through
 * {@link stripSealedCleartext}:
 *  - the server's PULL responses to a workstation that does not ask for merged records, and reads
 *    `enc`. One that does gets {@link mergedRecordForPull} and seals it itself (ADR 0007);
 *  - the client's pull-apply (apps/web/src/sync/pull.ts) and local seal policy (repo/sealOptions.ts)
 *    — an IndexedDB row must never hold sealed-domain cleartext beside its envelope, because the
 *    envelope exists to protect the WORKSTATION DISK (a stolen laptop), not the TLS wire.
 */
import type { EntityKind } from './types.js'

/** Sync scaffolding kept outside the envelope when one is present. */
export const SEALED_PAYLOAD_META_KEYS = [
  'id',
  'kind',
  'siteId',
  'originDeviceId',
  'version',
  'createdAt',
  'createdBy',
  'createdDevice',
  'updatedAt',
  'updatedBy',
  'updatedDevice',
  'updatedAtHlc',
  'deletedAt',
  'deletedBy',
  'deleteReason',
  'del',
  'schemaVersion',
  'fieldMeta',
  'enc',
] as const

const FK = ['patientId', 'encounterId', 'pregnancyId'] as const

/**
 * Why the separation-of-duties fields sit in cleartext.
 *
 * A server that cannot READ a field cannot POLICE it: stripping `reportSignature` (or any field
 * {@link PRIVILEGED_FIELD_RULES} names) from a sealed patch would make `forbiddenFieldTransition`
 * see nothing to police, while the forged value still reaches every workstation inside `enc`
 * (`hydrate` lets `enc` win over the cleartext row).
 *
 * These are actor identifiers, staff names and timestamps — they say WHO DID WHAT, not who the
 * patient is. The host already sees `updatedBy` and `orderedAt`, so trading that much visibility
 * for enforceable accountability is the right way round for a medico-legal record.
 *
 * What deliberately stays SEALED: `reportConclusion` and `reportFindings`, clinical free text about
 * the patient. They cannot be gated by value; the act that makes them visible — `status →
 * 'reported'` — is gated instead, and `status` is a clearKey. See `privilegedFieldCoverage.test.ts`,
 * which fails if a future privileged rule names a field the server cannot see without saying so here.
 */

/**
 * Per-entity clearKeys (non-nominative index / FK skeleton). Must stay in lockstep with
 * `apps/web/src/repo/sealOptions.ts` — enforced by `sealOptions.contract.test.ts`.
 */
export const ENTITY_CLEAR_KEYS: Record<EntityKind, readonly string[]> = {
  Patient: ['readableId', 'mergedInto'],
  Pregnancy: ['patientId', 'status'],
  /**
   * `programId` stays clear because the cohort index (`[del+programId]` — "who is currently in
   * ANC", the morning follow-up list) is built on it, and an index over a sealed field returns
   * nothing. It is the same trade already made for `Appointment.programId`.
   *
   * `outcome` is sealed: "died", "pregnancy terminated" and "lost to follow-up" are the clinical
   * conclusion of the pathway, no query needs them outside the envelope, and the dates alone are
   * far less disclosing than the reason.
   */
  ProgramEnrollment: ['patientId', 'programId', 'subjectId', 'enrolledAt', 'exitedAt'],
  /**
   * `workflowCode`/`stateCode` are sealed — "high risk", "delivered" is the clinical content of a
   * transition, and nothing outside the envelope queries it: history is derived on the workstation
   * from an enrolment's rows, which are decrypted there anyway. Only the FK skeleton and the
   * chronological key stay clear.
   */
  ProgramStateTransition: ['patientId', 'enrollmentId', 'encounterId', 'effectiveAt'],
  // `sensitive`: the mark on a sensitive visit stays CLEAR so a read-ACL can gate that visit
  // without the DEK (server-side, or on a keyless station). A yes/no only — the clinical content
  // that makes a visit sensitive stays sealed in `enc`.
  Encounter: [...FK, 'periodStart', 'sensitive'],
  Observation: [...FK, 'effectiveDateTime', 'supersedes'],
  Consent: ['patientId', 'purpose', 'supersedes'],
  FormResponse: ['patientId', 'encounterId', 'formCode'],
  /**
   * `formVersion` is clear because Dexie indexes it: `&[code+formVersion]` is what enforces "one
   * definition per version, immutable" — and an index over a sealed field indexes nothing, so the
   * uniqueness it promises would never have fired. Same trade already paid on `Observation`, and
   * the same trap `conceptCode` fell into.
   *
   * It discloses nothing: a `FormDefinition` is a BLANK template, non-PHI by explicit decision
   * (`entityReadPermission('FormDefinition') === null`), and this field is its version string.
   */
  FormDefinition: ['code', 'status', 'formVersion'],
  Appointment: ['patientId', 'programId', 'scheduledStart', 'status'],
  // `status` and `reportSignature` are clear ON PURPOSE — see the separation-of-duties note above:
  // the server can only police a field it can read.
  ImagingOrder: ['patientId', 'status', 'orderedAt', 'reportSignature'],
  // `supersedes` stays clear so the revision chain is Dexie-indexed (the head lookup that decides
  // which prescription is still active), exactly as on `Observation` and `ClinicalReport`. It is a
  // UUID→UUID link, not clinical content — the same disclosure posture as those two.
  Prescription: ['patientId', 'status', 'prescribedAt', 'supersedes'],
  AllergyIntolerance: ['patientId', 'clinicalStatus', 'recordedAt'],
  // `coSignedBy` is a clearKey so the server can police the co-sign separation-of-duties act
  // (report:cosign) — the co-signature itself is sealed and invisible to the host. Mirrors
  // ImagingOrder.reportSignature.
  ClinicalReport: [...FK, 'status', 'supersedes', 'coSignedBy'],
  MedicalCertificate: [...FK, 'status', 'templateId', 'readableId', 'issuedAt'],
  Attachment: ['patientId', 'encounterId', 'category', 'sha256', 'objectKey', 'uploadStatus'],
  Tariff: ['code', 'category', 'priceXof', 'active'],
  // `issuedAt` stays clear like every sibling's primary timestamp (Prescription.prescribedAt,
  // MedicalCertificate.issuedAt): the schema indexes `[del+issuedAt]`
  // and `listRecentInvoices` pages the billing list from it. Sealed, the index is empty and
  // "Factures récentes" is permanently blank — a plain date is not PHI (status/patientId already clear).
  Invoice: ['readableId', 'patientId', 'encounterId', 'status', 'issuedAt'],
  Payment: [
    'invoiceId',
    'patientId',
    'method',
    'direction',
    'reversalOf',
    'amountXof',
    'receivedAt',
    // A receipt number names no one, and the cash closing lists receipts without decrypting.
    'receiptNo',
  ],
  // `quantityOnHand` is the derived on-hand total — operational, not PHI, and never
  // read off the row: every read derives it from the movement journal. It does NOT travel on the
  // wire (`stripForbiddenSyncFields`).
  StockItem: ['label', 'expiryDate', 'quantityOnHand', 'unit', 'reorderThreshold', 'batchNumber'],
  // `delta` is the journal SSOT for on-hand quantity. An integer count is not nominative; `patientId`
  // on a dispense already is. Clear so a keyless rematerialize can sum the journal.
  StockMovement: ['stockItemId', 'type', 'at', 'patientId', 'delta', 'batchNumber', 'expiryDate'],
  // No seal on the product path; strip is a no-op without `enc`. Every field listed is
  // server-policed (`PRIVILEGED_FIELD_RULES`): were `User` ever sealed, the job, the last day, the
  // signatory's name and number and the login must stay observable without it.
  User: ['role', 'accessEndsOn', 'professionalNumber', 'name', 'username'],
  UserPolicy: [],
  DebugRecord: ['label'],
  // The ACT CODE is deliberately NOT here: it is the clinical content of the record and stays inside
  // the envelope, exactly as a diagnosis code does on an `Observation`. Activity counts by code are
  // computed locally after decryption (the SNIS morbidity path already works that way).
  Procedure: ['patientId', 'encounterId', 'status', 'performedAt'],
  // `lotNumber` stays SEALED even though a recall wants to query it: a lot number plus a date
  // narrows to a handful of children, and the recall sweep decrypts locally anyway (same posture as
  // counting acts by code).
  Immunization: ['patientId', 'encounterId', 'status', 'administeredAt'],
  MedicationStatement: ['patientId', 'status', 'recordedAt'],
  // `pregnancyId` joins the FK skeleton so the antenatal record and its outcome can be linked
  // without opening either envelope.
  Delivery: [...FK, 'status', 'deliveredAt'],
  // The diagnosis CODE stays sealed, like every other clinical code. `clinicalStatus` is clear so
  // the active-problem index can be read without opening every envelope.
  Condition: ['patientId', 'encounterId', 'clinicalStatus', 'recordedAt'],
  // The FK skeleton plus the two fields the coding queue reads WITHOUT decrypting: `state` (the
  // `[del+state]` worklist index) and `effectiveDateTime` (chronological order, also the export's
  // event date). The clinical content — `typedText`, `conceptCode`, `assignedCode`,
  // `retainedLabel`, `rejectionReason` — stays sealed, exactly like a diagnosis code on an Observation.
  UncodedTerm: ['patientId', 'encounterId', 'obsId', 'state', 'effectiveDateTime'],
  // The FK skeleton plus the fields the worklist dedup reads WITHOUT decrypting: `dueCode` (the recall
  // key, half of the `[patientId+dueCode]` index) and `at` (history/recency). `dueCode` is an opaque
  // id, not clinical content. The channel, the outcome and the free-text `note` are sealed.
  ContactAttempt: ['patientId', 'dueCode', 'at'],
  // The overlap check that REFUSES a booking must read the window without a key, so `practitionerId`,
  // `start` and `end` stay clear — and they carry no PHI (a staff id and two wall-clock timestamps).
  // `reason` is a small enum (leave/on-call/training/other), also clear. Only the free-text `note`,
  // which may explain a personal reason, is sealed.
  PractitionerUnavailability: ['practitionerId', 'start', 'end', 'reason'],
  // Motives and agendas carry no patient: their whole content is a facility's public
  // offer. Clear, so a keyless desk and the indexes read them; sealing would protect nothing.
  VisitMotive: [
    'label',
    'durationMinutes',
    'audience',
    'practitionerIds',
    'instructions',
    'tariffId',
    'sensitive',
    'programId',
    'sortOrder',
    'active',
    'legacyTypeId',
  ],
  PractitionerAgenda: [
    'practitionerId',
    'onlineBookable',
    'acceptsNewPatients',
    'specialty',
    'languages',
    'presentation',
    'stepMinutes',
    'weekly',
  ],
  // Waiting list: the Dexie indexes narrow on [del+patientId] / [del+status] before any
  // decryption. Preferred practitioner, note and desired horizon stay sealed — unlike Appointment,
  // even programId is sealed here (no index needs it; the panel hydrates anyway).
  WaitlistEntry: ['patientId', 'status'],
  // Prescription templates: whose, shared or not, archived or not — what a station
  // filters on; the name and the lines stay sealed.
  PrescriptionTemplate: ['ownerId', 'shared', 'active'],
  // Day and series stay clear so the list of closings is indexable without a DEK. Counts
  // and the variance reason may name a drawer gap; they stay sealed — not patient PHI, but not a
  // query key either.
  CashClosing: ['businessDate', 'stationSeries', 'closedAt'],
}

function keepSetFor(kind: EntityKind): Set<string> {
  return new Set<string>([...SEALED_PAYLOAD_META_KEYS, ...ENTITY_CLEAR_KEYS[kind]])
}

/**
 * Drops sealed-domain cleartext when an `enc` envelope is present. Idempotent. Records without
 * `enc` are left untouched (cleartext IS the record).
 *
 * Also prunes `fieldMeta` entries for sealed fields so the wire and the store do not advertise
 * which nominative columns changed.
 */
export function stripSealedCleartext(
  kind: EntityKind,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (payload.enc == null) return payload
  const keep = keepSetFor(kind)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(payload)) {
    if (keep.has(k)) out[k] = v
  }
  if (out.fieldMeta && typeof out.fieldMeta === 'object' && !Array.isArray(out.fieldMeta)) {
    const fm = out.fieldMeta as Record<string, unknown>
    const next: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(fm)) {
      // Meta keys themselves are not field names; only retain HLC for columns we still ship clear.
      if (keep.has(k) && k !== 'fieldMeta' && k !== 'enc') next[k] = v
    }
    out.fieldMeta = next
  }
  return out
}

const META_KEYS: ReadonlySet<string> = new Set(SEALED_PAYLOAD_META_KEYS)

/** Is this field sealed on a workstation's disk, for this kind? */
export function isSealedField(kind: EntityKind, field: string): boolean {
  return !META_KEYS.has(field) && !ENTITY_CLEAR_KEYS[kind].includes(field)
}

/**
 * The record as the server merged it, for a workstation that seals it itself (ADR 0007).
 *
 * The envelope is left out: it is one workstation's copy, and the server cannot keep it in step with
 * what it merges. It stays when the server cannot tell that its own copy is whole, so that nothing
 * is lost: `fieldMeta` names the fields written, so a protected one that is missing here, or no
 * protected one at all, means some may exist only in the envelope.
 */
export function mergedRecordForPull(
  kind: EntityKind,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const { enc, ...record } = payload
  if (enc == null) return record
  const fieldMeta = payload.fieldMeta
  const written = fieldMeta && typeof fieldMeta === 'object' ? Object.keys(fieldMeta) : []
  const sealed = written.filter((field) => isSealedField(kind, field))
  const complete = sealed.length > 0 && sealed.every((field) => field in record)
  return complete ? record : payload
}
