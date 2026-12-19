/**
 * Shared contract between demo seed layers — keep thin so layers do not import each other.
 * Showcase and exhaustive both take {@link DemoShowcaseTenDeps} from the orchestrator.
 */
import type { KenelafiaDB } from '@/repo/db/schema'
import type { Encounter, InvoiceLine, Patient, Pregnancy } from '@kenelafia/domain/entities'
import type { DemoPharmacyStock } from './demoClinicalPaths'
import type { CpnVitalProfile, MgFollowUpProfile } from './demoLongitudinal'
import type { Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'

/** Mutable graft counters shared by showcase + exhaustive layers (and Settings `demoAdded`). */
export interface DemoSeedDetails {
  pregnancies: number
  encounters: number
  observations: number
  appointments: number
  consents: number
  invoices: number
  payments: number
  merged: number
  allergies: number
  prescriptions: number
  stockItems: number
  dispenses: number
  imagingOrders: number
  deliveries: number
  certificates: number
  programEnrollments: number
  procedures: number
  conditions: number
  formResponses: number
  /** Newborns registered through `Delivery.registerNewborn` — real Patient records. */
  newborns: number
  /** Signed clinical reports, all slices (plain + co-signed + amended). */
  reports: number
}

/** Index into `DEMO_PATIENTS` (11 seeded → 10 active once Diarra is merged). */
export const SHOWCASE_TEN = {
  KONATE: 0,
  DIALLO: 1,
  DIARRA: 2,
  DIARRA_DUP: 3,
  SIDIBE: 4,
  CISSE: 5,
  KEITA: 6,
  TOURE: 7,
  TRAORE: 8,
  MAIGA: 9,
  DIOP: 10,
  /** Open labour (salle de naissance board). */
  COULIBALY: 11,
  /** Twin delivery + newborns. */
  DOUMBIA: 12,
  /** Chronic male. */
  CAMARA: 13,
  /** Certificates / fitness. */
  KANTE: 14,
  /** Imaging. */
  SANGARE: 15,
} as const

/** Injected helpers for seed layers that write through real repos. */
export interface DemoShowcaseTenDeps {
  db: KenelafiaDB
  repos: Repositories
  ctx: WriteContext
  patients: Patient[]
  counters: DemoSeedDetails
  /** `null` at a facility that does not run the pharmacy. */
  pharmacyStock: DemoPharmacyStock | null
  at: (delta: number, h?: number) => string
  date: (delta: number) => string
  vitals: (
    enc: Encounter,
    when: string,
    obs: Record<string, import('@kenelafia/domain/entities').ObservationValue>,
    pregnancyId?: string,
  ) => Promise<Record<string, import('@kenelafia/domain/entities').ObservationValue>>
  /** An adult's constants with the height already recorded for her, and the BMI that follows. */
  settleHeight: (
    patientId: string,
    obs: Record<string, import('@kenelafia/domain/entities').ObservationValue>,
  ) => Promise<Record<string, import('@kenelafia/domain/entities').ObservationValue>>
  visit: (
    patient: Patient,
    typeCode: string,
    typeLabel: string,
    whenDelta: number,
    opts?: { pregnancy?: Pregnancy; finish?: boolean },
  ) => Promise<Encounter>
  invoice: (patient: Patient, lines: InvoiceLine[], encounterId?: string) => Promise<{ id: string }>
  pay: (
    invoiceId: string,
    method: 'cash' | 'mobile-money' | 'insurance-tp' | 'waiver',
    amountXof: number,
    reference?: string,
  ) => Promise<unknown>
  appointment: (
    patient: Patient,
    programId: string,
    startDelta: number,
    status: 'booked' | 'checked-in' | 'completed' | 'cancelled' | 'no-show',
    encounterId?: string,
  ) => Promise<void>
  consent: (
    patient: Patient,
    purpose: 'research' | 'care' | 'quality',
    decision: 'permit' | 'deny',
  ) => Promise<void>
  allergy: (patient: Patient, allergenCode: string, over?: Record<string, unknown>) => Promise<void>
  history: (enc: Encounter, conceptCode: string, codes: string[]) => Promise<void>
  diagnosis: (enc: Encounter, conceptCode: string, code: string) => Promise<void>
  bmi: (enc: Encounter, value: number) => Promise<void>
  seedCpnSeries: (
    patient: Patient,
    preg: Pregnancy,
    lmpDelta: number,
    profile: CpnVitalProfile,
    maxRank: 1 | 2 | 3 | 4,
  ) => Promise<Encounter[]>
  seedMgFollowUp: (
    patient: Patient,
    count: number,
    lastDelta: number,
    spanDays: number,
    base: Omit<MgFollowUpProfile, 'visitIndex' | 'visitCount'>,
  ) => Promise<Encounter[]>
  seedPedGrowth: (
    patient: Patient,
    count: number,
    lastDelta: number,
    spanDays: number,
    base: { poidsStart: number; tailleStart: number; ageMonthsStart: number },
  ) => Promise<Encounter[]>
  seedPaluEpisode: (
    patient: Patient,
    lastDelta: number,
    base: { poids: number; taille: number },
  ) => Promise<Encounter[]>
  cpnDay: (lmpDelta: number, rank: 1 | 2 | 3 | 4) => number
  lines: {
    CONSULT_CPN: InvoiceLine
    CONSULT_GEN: InvoiceLine
    ECHO: InvoiceLine
  }
  /** When true, keeps the Diarra duplicate pair for manual merge testing. */
  skipPatientMerge?: boolean
}
