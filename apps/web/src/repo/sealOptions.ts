import { type Permission, ENTITY_CLEAR_KEYS, type EntityKind } from '@kenelafia/api-contract'
import type { SyncMeta } from '@kenelafia/domain/syncMeta'
import type { RepositoryOptions } from './repository'

type SealOpts = Pick<RepositoryOptions<SyncMeta>, 'seal' | 'readPermission'>

function seal(clearKeys: readonly string[]): SealOpts['seal'] {
  return { clearKeys }
}

/**
 * Per-entity seal + read permission defaults.
 *
 * ClearKeys come from `@kenelafia/api-contract` (`ENTITY_CLEAR_KEYS`) so the local seal and the
 * server's pull-response strip agree. This table's scope is the workstation disk (what stays in
 * cleartext beside `enc`) and the pull strip — the push wire carries the full payload to the
 * trusted processor, unstripped. Read permissions stay browser-local here.
 *
 * Total `Record`, never `Partial`: a new `EntityKind` must decide security at compile time.
 */
export const ENTITY_SECURITY: Record<EntityKind, SealOpts> = {
  Patient: { seal: seal(ENTITY_CLEAR_KEYS.Patient), readPermission: 'patient:read' },
  Pregnancy: { seal: seal(ENTITY_CLEAR_KEYS.Pregnancy), readPermission: 'clinical:read' },
  Encounter: { seal: seal(ENTITY_CLEAR_KEYS.Encounter), readPermission: 'clinical:read' },
  Observation: { seal: seal(ENTITY_CLEAR_KEYS.Observation), readPermission: 'clinical:read' },
  Consent: { seal: seal(ENTITY_CLEAR_KEYS.Consent), readPermission: 'patient:read' },
  FormResponse: { seal: seal(ENTITY_CLEAR_KEYS.FormResponse), readPermission: 'clinical:read' },
  FormDefinition: { seal: seal(ENTITY_CLEAR_KEYS.FormDefinition), readPermission: 'clinical:read' },
  // MedicalSecretary holds `appointment:write` and `patient:read`, never `clinical:read`.
  Appointment: { seal: seal(ENTITY_CLEAR_KEYS.Appointment), readPermission: 'patient:read' },
  ImagingOrder: { seal: seal(ENTITY_CLEAR_KEYS.ImagingOrder), readPermission: 'clinical:read' },
  Prescription: { seal: seal(ENTITY_CLEAR_KEYS.Prescription), readPermission: 'clinical:read' },
  AllergyIntolerance: {
    seal: seal(ENTITY_CLEAR_KEYS.AllergyIntolerance),
    readPermission: 'clinical:read',
  },
  ClinicalReport: { seal: seal(ENTITY_CLEAR_KEYS.ClinicalReport), readPermission: 'clinical:read' },
  MedicalCertificate: {
    seal: seal(ENTITY_CLEAR_KEYS.MedicalCertificate),
    readPermission: 'clinical:read',
  },
  Attachment: { seal: seal(ENTITY_CLEAR_KEYS.Attachment), readPermission: 'clinical:read' },
  Tariff: { seal: seal(ENTITY_CLEAR_KEYS.Tariff), readPermission: 'billing:read' },
  Invoice: { seal: seal(ENTITY_CLEAR_KEYS.Invoice), readPermission: 'billing:read' },
  Payment: { seal: seal(ENTITY_CLEAR_KEYS.Payment), readPermission: 'billing:read' },
  CashClosing: { seal: seal(ENTITY_CLEAR_KEYS.CashClosing), readPermission: 'billing:read' },
  StockItem: { seal: seal(ENTITY_CLEAR_KEYS.StockItem), readPermission: 'pharmacy:write' },
  StockMovement: { seal: seal(ENTITY_CLEAR_KEYS.StockMovement), readPermission: 'pharmacy:write' },
  User: { readPermission: 'admin:users' },
  UserPolicy: { readPermission: 'admin:users' },
  DebugRecord: { seal: seal(ENTITY_CLEAR_KEYS.DebugRecord), readPermission: 'admin:sync' },
  Procedure: { seal: seal(ENTITY_CLEAR_KEYS.Procedure), readPermission: 'clinical:read' },
  Immunization: { seal: seal(ENTITY_CLEAR_KEYS.Immunization), readPermission: 'clinical:read' },
  MedicationStatement: {
    seal: seal(ENTITY_CLEAR_KEYS.MedicationStatement),
    readPermission: 'clinical:read',
  },
  Delivery: { seal: seal(ENTITY_CLEAR_KEYS.Delivery), readPermission: 'clinical:read' },
  Condition: { seal: seal(ENTITY_CLEAR_KEYS.Condition), readPermission: 'clinical:read' },
  ProgramEnrollment: {
    seal: seal(ENTITY_CLEAR_KEYS.ProgramEnrollment),
    readPermission: 'clinical:read',
  },
  ProgramStateTransition: {
    seal: seal(ENTITY_CLEAR_KEYS.ProgramStateTransition),
    readPermission: 'clinical:read',
  },
  UncodedTerm: {
    seal: seal(ENTITY_CLEAR_KEYS.UncodedTerm),
    readPermission: 'clinical:read',
  },
  ContactAttempt: {
    seal: seal(ENTITY_CLEAR_KEYS.ContactAttempt),
    readPermission: 'patient:read',
  },
  // Same as `Appointment`: booking roles need to read these. Only the free-text `note` is sealed.
  PractitionerUnavailability: {
    seal: seal(ENTITY_CLEAR_KEYS.PractitionerUnavailability),
    readPermission: 'patient:read',
  },
  // Public offer of the facility, no patient data in it — every field stays clear. Read by
  // booking/front-desk staff (`patient:read`).
  VisitMotive: { seal: seal(ENTITY_CLEAR_KEYS.VisitMotive), readPermission: 'patient:read' },
  PractitionerAgenda: {
    seal: seal(ENTITY_CLEAR_KEYS.PractitionerAgenda),
    readPermission: 'patient:read',
  },
  // Prescription templates: a prescriber's drug lines, no patient in them; read in the
  // clinical band, like the prescriptions they start.
  PrescriptionTemplate: {
    seal: seal(ENTITY_CLEAR_KEYS.PrescriptionTemplate),
    readPermission: 'clinical:read',
  },
  // Scheduling surface like `Appointment`: `patient:read` so the front desk works the queue.
  WaitlistEntry: {
    seal: seal(ENTITY_CLEAR_KEYS.WaitlistEntry),
    readPermission: 'patient:read',
  },
}

export function securityOptions<K extends EntityKind>(kind: K): SealOpts {
  return ENTITY_SECURITY[kind]
}

export const ENTITY_READ_PERMISSION: Record<EntityKind, Permission> = Object.fromEntries(
  Object.entries(ENTITY_SECURITY).map(([kind, opts]) => [kind, opts.readPermission]),
) as Record<EntityKind, Permission>

/**
 * Drops sealed-domain cleartext from a replicated payload before Dexie store (pull-apply path).
 * Implementation SSOT: `@kenelafia/api-contract` `stripSealedCleartext` (the pull
 * response and the local disk are stripped; the push wire is not).
 */
export { stripSealedCleartext } from '@kenelafia/api-contract'
