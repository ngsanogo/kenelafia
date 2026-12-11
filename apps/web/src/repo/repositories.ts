import type { KenelafiaDB } from '@/repo/db/schema'
import type {
  Appointment,
  Attachment,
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
  Procedure,
  Immunization,
  MedicationStatement,
  Delivery,
  Condition,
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
  StockItem,
  StockMovement,
  Tariff,
  User,
  UserPolicy,
} from '@kenelafia/domain/entities'
import { isAppendOnlyEntityKind } from '@kenelafia/api-contract'
import { Repository, type RepositoryOptions, type WriteContext } from './repository'
import type { KeyProvider } from './keyProvider'
import type { ReadGuard } from '@/auth/readGuard'
import { securityOptions } from './sealOptions'
import { derivePatientFields } from '@kenelafia/domain/normalize'
import { assertPatientMotherLink } from './assertPatientMotherLink'
import {
  SINGLETON,
  counterKey,
  formatReadableId,
  stationSequence,
  type DeviceSingleton,
  type SiteSingleton,
} from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'

/** Patient fields computed by the repository (caller may omit them). */
type PatientManaged =
  | 'readableId'
  | 'familyNormalized'
  | 'givenNormalized'
  | 'familyPhonetic'
  | 'phoneticTokens'
  | 'phoneDigits'
  | 'birthYear'

const PATIENT_MANAGED_KEYS: readonly PatientManaged[] = [
  'readableId',
  'familyNormalized',
  'givenNormalized',
  'familyPhonetic',
  'phoneticTokens',
  'phoneDigits',
  'birthYear',
]

/**
 * The record number of a new chart, within this workstation's own numbering block (e.g.
 * `CDB-2620001K`): offline registrations partition by station so two workstations never issue the
 * same number. A workstation the server has not numbered yet falls back to the facility-wide
 * counter, station 0.
 */
async function allocateReadableId(
  db: KenelafiaDB,
  _draft: Partial<Patient>,
  ctx: WriteContext,
): Promise<Partial<Patient>> {
  const yy = Number.parseInt(nowIso().slice(0, 4), 10) % 100
  const device = (await db.singletons.get(SINGLETON.device)) as DeviceSingleton | undefined
  const stationNo = device?.stationNo ?? 0
  const key =
    stationNo > 0 ? `patient:${ctx.siteId}:${stationSeries(device)}:${yy}` : counterKey(ctx.siteId, yy)
  const counter = await db.readableIdCounters.get(key)
  const seq = counter?.next ?? 1
  const sequence = stationSequence(stationNo, seq)
  await db.readableIdCounters.put({ key, next: seq + 1 })
  const site = (await db.singletons.get(SINGLETON.site)) as SiteSingleton | undefined
  const prefix = site?.codePrefix ?? 'XXX'
  return { readableId: formatReadableId(prefix, yy, sequence) }
}

const patientOptions: RepositoryOptions<Patient> = {
  derive: (full) => {
    const f = full
    if (f.family == null || f.given == null || f.birthDate == null) return {}
    return derivePatientFields({
      family: f.family,
      given: f.given,
      birthDate: f.birthDate,
      phone: f.phone,
    })
  },
  deriveTriggers: ['family', 'given', 'phone', 'birthDate'],
  allocate: allocateReadableId,
  managedKeys: PATIENT_MANAGED_KEYS,
  ...securityOptions('Patient'),
  assertWrite: assertPatientMotherLink,
}

/**
 * `F-<yy>-<series>-<sequence>`: the counter runs per workstation series (like receipts), so two
 * workstations invoicing offline never issue the same number.
 */
async function allocateInvoiceNumber(
  db: KenelafiaDB,
  _draft: Partial<Invoice>,
  ctx: WriteContext,
): Promise<Partial<Invoice>> {
  const yy = Number.parseInt(nowIso().slice(0, 4), 10) % 100
  const device = (await db.singletons.get(SINGLETON.device)) as DeviceSingleton | undefined
  const series = stationSeries(device)
  const key = `invoice:${ctx.siteId}:${series}:${yy}`
  const counter = await db.readableIdCounters.get(key)
  const seq = counter?.next ?? 1
  await db.readableIdCounters.put({ key, next: seq + 1 })
  const yyStr = yy.toString().padStart(2, '0')
  const seqStr = seq.toString().padStart(4, '0')
  return { readableId: `F-${yyStr}-${series}-${seqStr}` }
}

/**
 * This workstation's receipt series: `P03` once the server has numbered it at sign-in; before
 * that, `X` plus four characters of the device id — a series no server-issued code can take and
 * unlikely to collide with another workstation's.
 */
export function stationSeries(
  device: Pick<DeviceSingleton, 'deviceId' | 'stationNo'> | undefined,
): string {
  if (device?.stationNo != null) return `P${String(device.stationNo).padStart(2, '0')}`
  const raw = (device?.deviceId ?? '').replace(/[^0-9a-f]/gi, '').toUpperCase()
  return `X${raw.slice(0, 4).padEnd(4, '0')}`
}

/**
 * `R-<year>-<series>-<sequence>`: continuous within one workstation's series, offline included.
 * The counter lives in the same transaction as the payment it numbers, so a power cut never burns
 * or repeats a number.
 */
async function allocateReceiptNumber(
  db: KenelafiaDB,
  _draft: Partial<Payment>,
  ctx: WriteContext,
): Promise<Partial<Payment>> {
  const year = nowIso().slice(0, 4)
  const device = (await db.singletons.get(SINGLETON.device)) as DeviceSingleton | undefined
  const series = stationSeries(device)
  const key = `receipt:${ctx.siteId}:${series}:${year}`
  const counter = await db.readableIdCounters.get(key)
  const seq = counter?.next ?? 1
  await db.readableIdCounters.put({ key, next: seq + 1 })
  return { receiptNo: `R-${year}-${series}-${String(seq).padStart(6, '0')}` }
}

export interface Repositories {
  /** The key these repositories seal with: what they journal is sealed with it too. */
  keyProvider: KeyProvider
  patients: Repository<Patient, PatientManaged>
  pregnancies: Repository<Pregnancy>
  encounters: Repository<Encounter>
  observations: Repository<Observation>
  consents: Repository<Consent>
  formResponses: Repository<FormResponse>
  formDefinitions: Repository<FormDefinitionEntity>
  appointments: Repository<Appointment>
  imagingOrders: Repository<ImagingOrder>
  prescriptions: Repository<Prescription>
  allergies: Repository<AllergyIntolerance>
  stockItems: Repository<StockItem>
  stockMovements: Repository<StockMovement>
  users: Repository<User>
  userPolicies: Repository<UserPolicy>
  debugRecords: Repository<DebugRecord>
  tariffs: Repository<Tariff>
  invoices: Repository<Invoice, 'readableId'>
  payments: Repository<Payment, 'receiptNo'>
  cashClosings: Repository<CashClosing>
  reports: Repository<ClinicalReport>
  certificates: Repository<MedicalCertificate>
  attachments: Repository<Attachment>
  procedures: Repository<Procedure>
  immunizations: Repository<Immunization>
  medicationStatements: Repository<MedicationStatement>
  deliveries: Repository<Delivery>
  conditions: Repository<Condition>
  programEnrollments: Repository<ProgramEnrollment>
  programStateTransitions: Repository<ProgramStateTransition>
  uncodedTerms: Repository<UncodedTerm>
  contactAttempts: Repository<ContactAttempt>
  practitionerUnavailabilities: Repository<PractitionerUnavailability>
  visitMotives: Repository<VisitMotive>
  practitionerAgendas: Repository<PractitionerAgenda>
  prescriptionTemplates: Repository<PrescriptionTemplate>
  waitlistEntries: Repository<WaitlistEntry>
}

export function makeRepositories(
  db: KenelafiaDB,
  keyProvider?: KeyProvider,
  readGuard?: ReadGuard,
  opts?: { allowCleartextWrites?: boolean },
): Repositories {
  /**
   * `appendOnly` is derived from `APPEND_ONLY_ENTITY_KINDS` (shared contract), never redeclared
   * here — the server relies on the same source so the two sides can't disagree on which entities
   * are append-only.
   */
  const allowCleartextWrites = opts?.allowCleartextWrites === true
  const R = <T extends import('@kenelafia/domain/syncMeta').SyncMeta, O extends keyof T = never>(
    kind: T['kind'],
    extra: RepositoryOptions<T> = {},
  ) =>
    new Repository<T, O>(
      db,
      kind,
      {
        ...securityOptions(kind),
        appendOnly: isAppendOnlyEntityKind(kind),
        allowCleartextWrites,
        ...extra,
      },
      keyProvider,
      readGuard,
    )

  return {
    keyProvider: keyProvider ?? { getDek: () => undefined },
    patients: new Repository<Patient, PatientManaged>(
      db,
      'Patient',
      { ...patientOptions, allowCleartextWrites },
      keyProvider,
      readGuard,
    ),
    pregnancies: R('Pregnancy'),
    encounters: R('Encounter'),
    observations: R('Observation'),
    consents: R('Consent'),
    formResponses: R('FormResponse'),
    formDefinitions: R('FormDefinition'),
    appointments: R('Appointment'),
    imagingOrders: R('ImagingOrder'),
    prescriptions: R('Prescription'),
    allergies: R('AllergyIntolerance'),
    stockItems: R('StockItem'),
    stockMovements: R('StockMovement'),
    users: R('User', { redactKeys: ['passwordHash'] }),
    userPolicies: R('UserPolicy'),
    debugRecords: R('DebugRecord'),
    tariffs: R('Tariff'),
    invoices: new Repository<Invoice, 'readableId'>(
      db,
      'Invoice',
      {
        ...securityOptions('Invoice'),
        allocate: allocateInvoiceNumber,
        managedKeys: ['readableId'],
        allowCleartextWrites,
      },
      keyProvider,
      readGuard,
    ),
    payments: new Repository<Payment, 'receiptNo'>(
      db,
      'Payment',
      {
        ...securityOptions('Payment'),
        allocate: allocateReceiptNumber,
        managedKeys: ['receiptNo'],
        allowCleartextWrites,
      },
      keyProvider,
      readGuard,
    ),
    cashClosings: R('CashClosing'),
    reports: R('ClinicalReport'),
    certificates: R('MedicalCertificate'),
    attachments: R('Attachment'),
    procedures: R('Procedure'),
    immunizations: R('Immunization'),
    medicationStatements: R('MedicationStatement'),
    deliveries: R('Delivery'),
    conditions: R('Condition'),
    programEnrollments: R('ProgramEnrollment'),
    programStateTransitions: R('ProgramStateTransition'),
    uncodedTerms: R('UncodedTerm'),
    contactAttempts: R('ContactAttempt'),
    practitionerUnavailabilities: R('PractitionerUnavailability'),
    visitMotives: R('VisitMotive'),
    practitionerAgendas: R('PractitionerAgenda'),
    prescriptionTemplates: R('PrescriptionTemplate'),
    waitlistEntries: R('WaitlistEntry'),
  }
}
