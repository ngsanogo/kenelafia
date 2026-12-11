import Dexie, { type Table } from 'dexie'
import type {
  AccessLogEntry,
  Appointment,
  Attachment,
  AttachmentBlob,
  ClinicalReport,
  MedicalCertificate,
  Consent,
  DebugRecord,
  Encounter,
  FormDefinitionEntity,
  FormResponse,
  Invoice,
  ImagingOrder,
  Observation,
  Patient,
  Payment,
  CashClosing,
  Pregnancy,
  Prescription,
  AllergyIntolerance,
  ProgramEnrollment,
  ProgramStateTransition,
  UncodedTerm,
  ContactAttempt,
  PractitionerUnavailability,
  PractitionerAgenda,
  PrescriptionTemplate,
  VisitMotive,
  WaitlistEntry,
  Procedure,
  Immunization,
  MedicationStatement,
  Delivery,
  Condition,
  StockItem,
  StockMovement,
  Tariff,
  User,
  UserPolicy,
} from '@kenelafia/domain/entities'
import type { ChangeLogEntry } from '@kenelafia/domain/changelog'
import type { ReadableIdCounter, Singleton } from '@kenelafia/domain/identity'
import type { TelemetryRow } from '@/telemetry/row'

/**
 * IndexedDB database (via Dexie) — encrypted local buffer + outbox.
 * Establishment source of truth = PostgreSQL server; IndexedDB is a resilient anti-outage cache.
 *
 * IndexedDB gives all-or-nothing atomic transactions on every target, including Safari iPad.
 * `chromeTransactionDurability: 'strict'` forces the disk flush at commit on Chromium, so a
 * write is never lost to a power outage while "committed but not yet on disk".
 *
 * An upgrade runs in one atomic transaction: a power cut during it rolls everything back and
 * Dexie replays it on the next open. The `schemaVersion` carried by each entity is a separate
 * gate, between application versions on different workstations.
 */
export const DB_SCHEMA_VERSION = 45

/**
 * UI channel for the database's multi-tab lifecycle events. `blocked`: our version bump is
 * blocked by an old tab still open, so `open()` stays pending forever unless this is signaled.
 * `versionchange`: another tab bumped a new version, so we release the database and invite this
 * tab to reload. A CustomEvent lets the app subscribe to it instead of only logging to console.
 */
export type DbLifecycleEvent = 'blocked' | 'versionchange'
export const DB_LIFECYCLE_EVENT = 'kenelafia:db-lifecycle'
function emitDbLifecycle(kind: DbLifecycleEvent): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<DbLifecycleEvent>(DB_LIFECYCLE_EVENT, { detail: kind }))
  }
}

export class KenelafiaDB extends Dexie {
  patients!: Table<Patient, string>
  pregnancies!: Table<Pregnancy, string>
  encounters!: Table<Encounter, string>
  observations!: Table<Observation, string>
  consents!: Table<Consent, string>
  formResponses!: Table<FormResponse, string>
  formDefinitions!: Table<FormDefinitionEntity, string>
  users!: Table<User, string>
  userPolicies!: Table<UserPolicy, string>
  appointments!: Table<Appointment, string>
  imagingOrders!: Table<ImagingOrder, string>
  procedures!: Table<Procedure, string>
  immunizations!: Table<Immunization, string>
  medicationStatements!: Table<MedicationStatement, string>
  deliveries!: Table<Delivery, string>
  conditions!: Table<Condition, string>
  prescriptions!: Table<Prescription, string>
  allergies!: Table<AllergyIntolerance, string>
  stockItems!: Table<StockItem, string>
  stockMovements!: Table<StockMovement, string>
  debugRecords!: Table<DebugRecord, string>
  tariffs!: Table<Tariff, string>
  invoices!: Table<Invoice, string>
  payments!: Table<Payment, string>
  cashClosings!: Table<CashClosing, string>
  clinicalReports!: Table<ClinicalReport, string>
  medicalCertificates!: Table<MedicalCertificate, string>
  attachments!: Table<Attachment, string>
  attachmentBlobs!: Table<AttachmentBlob, string>
  programEnrollments!: Table<ProgramEnrollment, string>
  programStateTransitions!: Table<ProgramStateTransition, string>
  uncodedTerms!: Table<UncodedTerm, string>
  contactAttempts!: Table<ContactAttempt, string>
  practitionerUnavailabilities!: Table<PractitionerUnavailability, string>
  visitMotives!: Table<VisitMotive, string>
  practitionerAgendas!: Table<PractitionerAgenda, string>
  prescriptionTemplates!: Table<PrescriptionTemplate, string>
  waitlistEntries!: Table<WaitlistEntry, string>
  changeLog!: Table<ChangeLogEntry, number>
  accessLog!: Table<AccessLogEntry, number>
  singletons!: Table<Singleton, string>
  readableIdCounters!: Table<ReadableIdCounter, string>
  telemetry!: Table<TelemetryRow, string>

  constructor(name: string) {
    super(name, { chromeTransactionDurability: 'strict' })

    // The current schema, declared whole. On a database created by an earlier declaration, Dexie
    // diffs the installed stores and indexes against this one and adds or drops what differs, in
    // one atomic upgrade transaction. A change that must rewrite stored rows adds a further
    // `version(n).upgrade()` block below this one; a change to stores or indexes alone edits this
    // declaration and raises `DB_SCHEMA_VERSION`.
    //
    // Index rules every line follows. `del` (0|1) is the indexable mirror of `deletedAt`, and
    // every read filters on it first, hence the `[del+…]` compounds. IndexedDB indexes neither
    // null, undefined nor booleans, so a boolean (`active`) is filtered in memory. A sealed field
    // lives inside `enc` (`ENTITY_CLEAR_KEYS`), so an index over it would silently index nothing:
    // only clearKeys are indexed. `readableId` is not unique: two offline workstations can mint
    // the same display number, and a unique index would abort the pull's `bulkPut` and stop the
    // site's synchronisation; the UUID `id` carries identity.
    this.version(DB_SCHEMA_VERSION).stores({
      patients: 'id, readableId, del, mergedInto, updatedAt, updatedAtHlc',
      pregnancies: 'id, patientId, status, del, updatedAtHlc, [del+patientId]',
      encounters:
        'id, patientId, pregnancyId, periodStart, del, updatedAtHlc, [del+patientId], [patientId+periodStart]',
      // `[del+parentId]` reads the members of a structured group; `parentId` alone serves integrity
      // checks that must see deleted members too.
      observations:
        'id, patientId, encounterId, pregnancyId, effectiveDateTime, supersedes, parentId, del, updatedAtHlc, [del+patientId], [del+parentId]',
      consents:
        'id, patientId, purpose, del, updatedAtHlc, supersedes, [del+patientId], [patientId+purpose]',
      formResponses: 'id, patientId, encounterId, formCode, del, updatedAtHlc',
      formDefinitions: 'id, code, status, del, updatedAtHlc, &[code+formVersion]',
      // `username` stays non-unique: a duplicate received by sync must never fail the open; the
      // pull renames it instead (`reconcileUsernames`).
      users: 'id, del, name, username',
      userPolicies: 'id, userId, del, updatedAtHlc, [del+userId]',
      appointments:
        'id, patientId, programId, scheduledStart, status, del, updatedAtHlc, [del+patientId], [del+scheduledStart], [scheduledStart+status]',
      imagingOrders:
        'id, patientId, status, orderedAt, del, updatedAtHlc, [del+patientId], [del+status]',
      procedures: 'id, patientId, status, performedAt, del, updatedAtHlc, [del+patientId], [del+status]',
      immunizations:
        'id, patientId, status, administeredAt, del, updatedAtHlc, [del+patientId], [del+status]',
      medicationStatements: 'id, patientId, status, recordedAt, del, updatedAtHlc, [del+patientId]',
      deliveries:
        'id, patientId, pregnancyId, status, deliveredAt, del, updatedAtHlc, [del+patientId], [del+pregnancyId], [del+status]',
      conditions:
        'id, patientId, clinicalStatus, recordedAt, del, updatedAtHlc, [del+patientId], [del+clinicalStatus]',
      // `supersedes` finds the revision that replaced a prescription.
      prescriptions:
        'id, patientId, status, prescribedAt, supersedes, del, updatedAtHlc, [del+patientId], [del+status]',
      allergies:
        'id, patientId, clinicalStatus, recordedAt, del, updatedAtHlc, [del+patientId], [del+clinicalStatus]',
      stockItems: 'id, label, del, updatedAtHlc, expiryDate',
      stockMovements: 'id, stockItemId, type, at, patientId, del, updatedAtHlc, [del+stockItemId]',
      debugRecords: 'id, del, label',
      tariffs: 'id, code, category, del, updatedAtHlc',
      invoices:
        'id, readableId, patientId, encounterId, status, del, updatedAtHlc, issuedAt, [del+patientId], [del+status], [del+issuedAt]',
      payments:
        'id, invoiceId, patientId, method, direction, reversalOf, del, updatedAtHlc, [del+invoiceId], [del+patientId]',
      cashClosings:
        'id, businessDate, stationSeries, closedAt, del, updatedAtHlc, [del+businessDate], [del+stationSeries], [del+stationSeries+businessDate]',
      clinicalReports:
        'id, patientId, encounterId, status, supersedes, del, updatedAtHlc, [del+patientId], [del+encounterId], [del+status]',
      medicalCertificates:
        'id, readableId, patientId, status, templateId, issuedAt, del, updatedAtHlc, [del+patientId], [del+status]',
      // `[del+uploadStatus]` lets blob sync find the attachments it has to move without a scan.
      attachments:
        'id, patientId, encounterId, category, sha256, uploadStatus, del, updatedAtHlc, [del+patientId], [del+encounterId], [del+uploadStatus]',
      // Raw bytes, kept out of the entity row and the change log, keyed by the attachment id.
      attachmentBlobs: 'id',
      programEnrollments:
        'id, patientId, programId, subjectId, enrolledAt, del, updatedAtHlc, [del+patientId], [del+programId]',
      programStateTransitions:
        'id, enrollmentId, patientId, effectiveAt, del, updatedAtHlc, [del+patientId], [del+enrollmentId]',
      uncodedTerms:
        'id, patientId, encounterId, obsId, state, effectiveDateTime, del, updatedAtHlc, [del+patientId], [del+obsId], [del+state]',
      // `[del+patientId+dueCode]` hides a recall line someone already worked, without decrypting.
      contactAttempts:
        'id, patientId, dueCode, at, del, updatedAtHlc, [del+patientId], [del+patientId+dueCode]',
      practitionerUnavailabilities:
        'id, practitionerId, start, end, del, updatedAtHlc, [del+practitionerId]',
      waitlistEntries: 'id, patientId, status, del, updatedAtHlc, [del+patientId], [del+status]',
      visitMotives: 'id, del, updatedAtHlc',
      practitionerAgendas: 'id, practitionerId, del, updatedAtHlc',
      // A handful per prescriber: listed whole and filtered in memory (owner, shared, active).
      prescriptionTemplates: 'id, ownerId, del, updatedAtHlc',
      // Append-only write journal: `++seq` is the local order, `changeId` the replay idempotence key.
      // `[entityType+syncState]` is the pull's anti-loss query (this type's unpushed changes).
      changeLog:
        '++seq, &changeId, entityId, entityType, category, syncState, hlc, [entityId+seq], [syncState+seq], [entityType+syncState]',
      // Append-only read journal (who opened which record).
      accessLog: '++seq, at, userId, action, targetId',
      singletons: 'key',
      readableIdCounters: 'key',
      // Aggregated technical counters (no PHI). The key is composed by hand rather than a
      // `[day+code+module]` compound, because a row without a module would drop out of the index.
      telemetry: 'key, day, [day+code]',
    })

    // Multi-tab handlers — routed to the UI, not the console.
    this.on('versionchange', () => {
      this.close() // release the database to let the other tab bump the new version
      emitDbLifecycle('versionchange')
    })
    this.on('blocked', () => emitDbLifecycle('blocked'))
  }
}

/** Dexie table for each entity type (the repository binds to it by this name). */
export const ENTITY_TABLE = {
  Patient: 'patients',
  Pregnancy: 'pregnancies',
  Encounter: 'encounters',
  Observation: 'observations',
  Consent: 'consents',
  FormResponse: 'formResponses',
  FormDefinition: 'formDefinitions',
  Appointment: 'appointments',
  ImagingOrder: 'imagingOrders',
  Prescription: 'prescriptions',
  AllergyIntolerance: 'allergies',
  StockItem: 'stockItems',
  StockMovement: 'stockMovements',
  User: 'users',
  UserPolicy: 'userPolicies',
  DebugRecord: 'debugRecords',
  Tariff: 'tariffs',
  Invoice: 'invoices',
  Payment: 'payments',
  CashClosing: 'cashClosings',
  ClinicalReport: 'clinicalReports',
  MedicalCertificate: 'medicalCertificates',
  Attachment: 'attachments',
  Procedure: 'procedures',
  Immunization: 'immunizations',
  MedicationStatement: 'medicationStatements',
  Delivery: 'deliveries',
  Condition: 'conditions',
  ProgramEnrollment: 'programEnrollments',
  ProgramStateTransition: 'programStateTransitions',
  UncodedTerm: 'uncodedTerms',
  ContactAttempt: 'contactAttempts',
  PractitionerUnavailability: 'practitionerUnavailabilities',
  VisitMotive: 'visitMotives',
  PractitionerAgenda: 'practitionerAgendas',
  PrescriptionTemplate: 'prescriptionTemplates',
  WaitlistEntry: 'waitlistEntries',
} as const

export type EntityTableName = (typeof ENTITY_TABLE)[keyof typeof ENTITY_TABLE]

/** Opens (or creates) one facility's database, named in the workspace registry (`app/workspaces.ts`). */
export function openDb(name: string): KenelafiaDB {
  return new KenelafiaDB(name)
}

/** How long we wait for IndexedDB `open()` before treating a multi-tab block as fatal. */
export const DB_OPEN_TIMEOUT_MS = 15_000

/**
 * `db.open()` can hang forever when another tab holds an older schema (`blocked` event).
 * The UI banner alone is not enough — boot never reaches Fatal. Race against a timeout so
 * createRuntime fails closed with a coded error the splash can surface.
 */
export class DbOpenTimeoutError extends Error {
  readonly code = 'DB_OPEN_TIMEOUT'
  constructor() {
    super('IndexedDB open timed out — another tab may be blocking a schema upgrade')
    this.name = 'DbOpenTimeoutError'
  }
}

export async function openDbWithTimeout(
  db: KenelafiaDB,
  timeoutMs: number = DB_OPEN_TIMEOUT_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      db.open(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DbOpenTimeoutError()), timeoutMs)
      }),
    ])
  } finally {
    if (timer != null) clearTimeout(timer)
  }
}
