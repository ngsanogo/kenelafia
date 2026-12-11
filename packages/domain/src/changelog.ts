import type { SealedBlob } from '@kenelafia/core/keyvault'
import type { EntityKind } from './syncMeta'
import type { FlowCategory, SyncState, WriteOp } from '@kenelafia/api-contract'

/** Merge domain for each entity type — SINGLE SOURCE (consumed by the repository). */
const FLOW_CATEGORY: Record<EntityKind, FlowCategory> = {
  Patient: 'demographic',
  Pregnancy: 'clinical',
  Encounter: 'clinical',
  Observation: 'clinical',
  Consent: 'clinical',
  FormResponse: 'clinical',
  Appointment: 'clinical',
  ImagingOrder: 'clinical',
  Prescription: 'clinical',
  AllergyIntolerance: 'clinical',
  FormDefinition: 'config',
  User: 'system',
  UserPolicy: 'system',
  DebugRecord: 'system',
  Tariff: 'config', // tariff grid = site configuration
  Invoice: 'financial',
  Payment: 'financial',
  CashClosing: 'financial',
  // Stock: dedicated merge domain (stock movement does not merge via naive LWW).
  StockItem: 'inventory',
  StockMovement: 'inventory',
  // Signed clinical report (reports module): clinical document (entity LWW, like Encounter).
  ClinicalReport: 'clinical',
  // Medical certificate: clinical document (entity LWW).
  MedicalCertificate: 'clinical',
  // Attachment (metadata): clinical document. Local to the workstation in v1 (bytes not synced).
  Attachment: 'clinical',
  Procedure: 'clinical',
  Immunization: 'clinical',
  MedicationStatement: 'clinical',
  Delivery: 'clinical',
  Condition: 'clinical',
  ProgramEnrollment: 'clinical',
  ProgramStateTransition: 'clinical',
  // Uncoded term: clinical (entity LWW, like Condition).
  UncodedTerm: 'clinical',
  ContactAttempt: 'clinical',
  // Practitioner unavailability: non-PHI scheduling resource, entity LWW, shared across
  // workstations — the same `config` band as `Tariff`, not `clinical` (it carries no patient data).
  PractitionerUnavailability: 'config',
  // Motives and agendas: facility configuration, entity LWW like the tariff grid.
  VisitMotive: 'config',
  PractitionerAgenda: 'config',
  // Prescription templates: a prescriber's configuration, no patient in them.
  PrescriptionTemplate: 'config',
  // Waiting-list entry: patient-bearing scheduling record — the same band as `Appointment`.
  WaitlistEntry: 'clinical',
}

export function flowCategoryOf(kind: EntityKind): FlowCategory {
  return FLOW_CATEGORY[kind]
}

/**
 * Change-log / outbox entry (append-only). Written IN THE SAME transaction as the state mutation →
 * the journal cannot miss or duplicate a validated write. Unit of push for future FHIR sync (source of
 * Provenance resources).
 */
export interface ChangeLogEntry {
  seq?: number // local ORDER cursor (Dexie auto-increment) — NOT an entity identity
  changeId: string // UUID for THIS entry — idempotence key for at-least-once replay
  entityType: EntityKind
  entityId: string // UUID of the affected entity
  category: FlowCategory // merge domain (demography LWW vs clinical append-only)
  op: WriteOp
  version: number // entity version AFTER the mutation
  baseVersion: number | null // applied version (null if create) → stale edit detection
  hlc: string // "millis:counter:nodeId" — nodeId = deviceId (tie-break authority)
  deviceId: string
  siteId: string
  authorId: string
  wallClock: string
  changedFields: string[] // for per-field LWW
  /** Cleartext patch (legacy / migration window). Absent when `encPatch` is set. */
  patch?: Record<string, unknown> // create → full state ; update → changed fields (+ their value = LWW snapshot)
  /** Sealed patch at rest (AES-GCM under session DEK). Opened in session for sync/replay. */
  encPatch?: SealedBlob
  syncState: SyncState // outbox state (state machine) — LOCAL bookkeeping, not synced
  attemptCount: number // send attempt count (backoff)
  errorHash?: string // fingerprint of the last error (dead-letter de-duplication)
  nextAttemptAt?: string // ISO — retry scheduling after an `error`
}
