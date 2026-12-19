import type {
  AboGroup,
  AdministrativeGender,
  BirthDatePrecision,
  MaritalStatus,
  PatientCoverage,
  RhesusFactor,
} from './entities'

/**
 * 100% SYNTHETIC DEMO data (the health-data rules — no real patient data in development or test). Realistic
 * synthetic fake patients (names, villages, phone numbers), mostly women of childbearing age
 * to exercise the ANC pathway. Every phone number is `+223 00 …`: no number of Mali's eight-digit
 * plan begins with 0, so a demo number can never belong to, call or text a real person.
 *
 * Handwritten for West-Africa ambulatory care — not a dump of Synthea, SMART-on-FHIR, GNU Health,
 * OpenMRS, OpenEMR or Eunomia/GiBleed corpora. Those demos are useful references for longitudinal
 * *shape* (e.g. GNU Health's fictitious Zenon-Betz family) or for OMOP *column* checks (Eunomia
 * headers via `pnpm eunomia:fetch`), but: GPL SQL dumps must not enter this MIT tree; OpenMRS
 * "large" demo sets are de-identified real records (forbidden here); Eunomia rows embed Athena
 * concept ids the public tree must not redistribute (ADR 0012); and the chart is never an OMOP
 * store (ADR 0019). Clinical density is grafted in `apps/web/src/demo/` with local codes and Mali names.
 *
 * Loaded via the REAL registration path (`repos.patients.create`): each record gets a real allocated
 * readable ID, at-rest encryption, change log, and enters search/dedup index — exactly like manual entry.
 *
 * ⚠️ TEST tool only. Remove (or leave disabled) before any production deployment.
 */

/**
 * Marker written in admin notes of each seeded record — stable idempotency / purge key, not a
 * clinician-facing watermark. The demo is the product: charts must read like ordinary usage.
 */
export const DEMO_SEED_VERSION = 15
/** Quiet admin-notes stamp: identifies synthetic rows without a clinician-facing « DÉMO » banner. */
export const DEMO_MARKER = `seed:${DEMO_SEED_VERSION} — synthetic`

/** True when admin notes mark a synthetic seed row (current or pre-v11 « DÉMO … » marker). */
export function isSeededDemoPatient(adminNotes: string | null | undefined): boolean {
  if (!adminNotes) return false
  return (
    adminNotes === DEMO_MARKER ||
    adminNotes.startsWith('seed:') ||
    adminNotes.startsWith('DÉMO') ||
    adminNotes.startsWith('DEMO')
  )
}

/**
 * Seed version encoded in {@link DEMO_MARKER} (`seed:15 — synthetic`), or `0` for a pre-v11
 * « DÉMO » marker / unknown. Used when adopting a pulled cohort so a stale facility copy still
 * triggers a reload under the current {@link DEMO_SEED_VERSION}.
 */
export function demoSeedVersionFromNotes(adminNotes: string | null | undefined): number {
  if (!adminNotes) return 0
  const m = /^seed:(\d+)\b/.exec(adminNotes)
  return m ? Number(m[1]) : 0
}

/**
 * Exactly how many patient records a demo seed creates. KNOWABLE, therefore ASSERTED exactly.
 *
 * Relaxing the count assertions to `>=` would disarm the only guard proving the reload purge works:
 * a reload that fails to purge the previous cohort would stack a second one on top, and `>=` would
 * not catch it. Keep these exact.
 */
/** Curated identity seeds in {@link DEMO_PATIENTS}. */
export const DEMO_SEEDED_PATIENTS = 16
/**
 * Newborns created mid-seed through `Delivery.registerNewborn`: Keïta's daughter (showcase) and
 * Doumbia's twins (exhaustive labour ward). They are real Patient rows carrying {@link DEMO_MARKER}.
 */
export const DEMO_SEEDED_NEWBORNS = 3
/** Every record a seed creates — what `DemoSeedResult.added` must report. */
export const DEMO_SEEDED_RECORDS = DEMO_SEEDED_PATIENTS + DEMO_SEEDED_NEWBORNS
/**
 * Records still ACTIVE after a seed run by a role holding `patient:merge` (the administrator): the
 * Diarra duplicate is merged away and tombstoned. A clinician cannot merge, so it keeps all
 * {@link DEMO_SEEDED_RECORDS}.
 */
export const DEMO_ACTIVE_AFTER_MERGE = DEMO_SEEDED_RECORDS - 1
/**
 * Background ANC cohort the LIVE demo seeds on top of the curated records — synthetic antenatal
 * patients whose age / parity / gestational-age-at-first-visit / haemoglobin follow realistic target
 * distributions (`demo/weightedCohort.ts`), so aggregate views and reports have a statistically
 * plausible active file rather than a handful of cherry-picked dossiers. Opt-driven
 * (`seedDemoData(..., { backgroundCohortCount })`), like `proceduralCount`: only the bootstrap path
 * requests it, so `DEMO_SEEDED_RECORDS` and the coverage suites that seed WITHOUT it stay exact. A seed
 * that requests it therefore creates `DEMO_SEEDED_RECORDS + DEMO_BACKGROUND_PATIENTS` records. Kept
 * modest so the demo bootstrap stays fast; deterministic at a fixed seed, so a reload re-creates the
 * same cohort and the purge gate holds.
 */
export const DEMO_BACKGROUND_PATIENTS = 14

/** Business fields of a demo record. Repository computes the rest (readable ID, derived fields, journal). */
export interface DemoPatientSeed {
  family: string
  given: string[]
  gender: AdministrativeGender
  birthDate: string // 'YYYY-MM-DD' — always populated (age, sort, dedup)
  birthDatePrecision: BirthDatePrecision
  birthDateEstimated: boolean
  birthDateRaw?: string
  village?: string
  commune?: string
  phone?: string
  occupation?: string
  maritalStatus?: MaritalStatus
  bloodGroup?: AboGroup
  rhesus?: RhesusFactor
  coverage?: PatientCoverage
  allergiesSummary?: string
  medicalHistorySummary?: string
}

/**
 * Synthetic records (demo v5 base): 10 dense longitudinal pathways (Konaté = "hero" record, Maïga =
 * child/vaccines, Traoré = surgery + cash desk…). Includes a near-duplicate pair ("Mariam Diarra") for
 * merge, all six coverage types, exact/estimated dates. Clinical pathway grafted by `seedShowcaseTen`
 * (demoShowcaseTen.ts).
 */
export const DEMO_PATIENTS: readonly DemoPatientSeed[] = [
  {
    family: 'Konaté',
    given: ['Aïssata'],
    gender: 'female',
    birthDate: '1993-05-14',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    village: 'Kati Coco',
    commune: 'Kati',
    phone: '+223 00 21 43 08',
    occupation: 'Commerçante',
    maritalStatus: 'married',
    bloodGroup: 'O',
    rhesus: 'positive',
    coverage: {
      type: 'amo',
      payer: 'CANAM',
      memberId: 'AMO-2019-004512',
      category: 'Salariée secteur privé',
      ratePercent: 70,
      directBilling: true,
    },
  },
  {
    family: 'Diallo',
    given: ['Fatoumata'],
    gender: 'female',
    birthDate: '1998-01-01',
    birthDatePrecision: 'year',
    birthDateEstimated: true,
    birthDateRaw: '1998',
    village: 'Kalabancoro',
    commune: 'Kati',
    phone: '+223 00 11 22 33',
    occupation: 'Ménagère',
    maritalStatus: 'married',
    bloodGroup: 'B',
    rhesus: 'positive',
    coverage: { type: 'program', notes: 'Gratuité CPN (programme national de santé maternelle).' },
  },
  {
    family: 'Diarra',
    given: ['Mariam'],
    gender: 'female',
    birthDate: '1990-07-22',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    village: 'Ségou centre',
    commune: 'Ségou',
    phone: '+223 00 55 44 33',
    occupation: 'Enseignante',
    maritalStatus: 'married',
    bloodGroup: 'A',
    rhesus: 'positive',
  },
  {
    family: 'Diarra',
    given: ['Mariam'],
    gender: 'female',
    birthDate: '1991-01-01',
    birthDatePrecision: 'estimated-age',
    birthDateEstimated: true,
    birthDateRaw: '~35 ans',
    village: 'Markala',
    commune: 'Ségou',
    phone: '+223 00 90 12 34',
    occupation: 'Ménagère',
    maritalStatus: 'married',
    bloodGroup: 'A',
    rhesus: 'positive',
    coverage: {
      type: 'other',
      payer: 'Assurance privée SUNU',
      memberId: 'SUNU-33421',
      ratePercent: 60,
      ceilingXof: 150000,
    },
  },
  {
    family: 'Sidibé',
    given: ['Kadiatou'],
    gender: 'female',
    birthDate: '2001-11-03',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    village: 'Sikasso Wayerma',
    commune: 'Sikasso',
    phone: '+223 00 45 67 89',
    occupation: 'Étudiante',
    maritalStatus: 'single',
    bloodGroup: 'O',
    rhesus: 'negative',
    coverage: { type: 'indigent', notes: 'Prise en charge sociale (attestation d’indigence).' },
  },
  {
    family: 'Cissé',
    given: ['Oumou'],
    gender: 'female',
    birthDate: '1987-02-19',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    village: 'Demo Quartier V',
    commune: 'Demo',
    phone: '+223 00 33 22 11',
    occupation: 'Couturière',
    maritalStatus: 'married',
    bloodGroup: 'AB',
    rhesus: 'positive',
    allergiesSummary: 'Allergie à la pénicilline (réaction cutanée signalée).',
  },
  {
    family: 'Keïta',
    given: ['Assitan'],
    gender: 'female',
    birthDate: '1985-01-01',
    birthDatePrecision: 'estimated-age',
    birthDateEstimated: true,
    birthDateRaw: '~41 ans',
    village: 'Kolokani',
    commune: 'Koulikoro',
    phone: '+223 00 88 99 00',
    occupation: 'Ménagère',
    maritalStatus: 'married',
    bloodGroup: 'A',
    rhesus: 'negative',
    coverage: {
      type: 'mutual',
      payer: 'Mutuelle des enseignants',
      memberId: 'MUTEN-77120',
      ratePercent: 80,
      verified: true,
    },
    medicalHistorySummary: 'Hypertension artérielle connue, suivie.',
  },
  {
    family: 'Touré',
    given: ['Bintou'],
    gender: 'female',
    birthDate: '2003-01-08',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    village: 'Kangaba',
    commune: 'Koulikoro',
    phone: '+223 00 56 78 90',
    occupation: 'Étudiante',
    maritalStatus: 'single',
    bloodGroup: 'O',
    rhesus: 'positive',
  },
  {
    family: 'Traoré',
    given: ['Modibo'],
    gender: 'male',
    birthDate: '1980-06-30',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    village: 'Kati Coco',
    commune: 'Kati',
    phone: '+223 00 10 20 30',
    occupation: 'Cultivateur',
    maritalStatus: 'married',
    bloodGroup: 'B',
    rhesus: 'positive',
  },
  {
    family: 'Maïga',
    given: ['Ibrahim'],
    gender: 'male',
    birthDate: '2019-04-11',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    village: 'Kati Coco',
    commune: 'Kati',
    maritalStatus: 'single',
    bloodGroup: 'O',
    rhesus: 'positive',
    medicalHistorySummary: 'Fils d’Aïssata Konaté — lien mère-enfant.',
  },
  {
    family: 'Diop',
    given: ['Moussa'],
    gender: 'male',
    birthDate: '1926-03-15',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    village: 'Quartier du Fleuve',
    commune: 'Bamako',
    phone: '+223 00 01 02 03',
    occupation: 'Retraité',
    maritalStatus: 'widowed',
    bloodGroup: 'A',
    rhesus: 'positive',
    medicalHistorySummary: 'HTA et diabète de longue date — archive gériatrique.',
  },
  // ── v8 archetypes (exhaustive coverage) ─────────────────────────────────
  {
    family: 'Coulibaly',
    given: ['Aminata'],
    gender: 'female',
    birthDate: '1995-09-02',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    village: 'Banamba',
    commune: 'Koulikoro',
    phone: '+223 00 44 55 66',
    occupation: 'Ménagère',
    maritalStatus: 'married',
    bloodGroup: 'O',
    rhesus: 'positive',
    coverage: { type: 'program', notes: 'Gratuité maternité.' },
    medicalHistorySummary: 'Grossesse à terme — travail en cours (salle de naissance).',
  },
  {
    family: 'Doumbia',
    given: ['Rokia'],
    gender: 'female',
    birthDate: '1991-12-18',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    village: 'Koulikoro ville',
    commune: 'Koulikoro',
    phone: '+223 00 12 34 56',
    occupation: 'Commerçante',
    maritalStatus: 'married',
    bloodGroup: 'B',
    rhesus: 'positive',
    coverage: {
      type: 'amo',
      payer: 'CANAM',
      memberId: 'AMO-2022-118800',
      ratePercent: 70,
      directBilling: true,
    },
    medicalHistorySummary: 'Accouchement gémellaire — lien mère-enfants.',
  },
  {
    family: 'Camara',
    given: ['Seydou'],
    gender: 'male',
    birthDate: '1975-04-22',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    village: 'Sikasso Wayerma',
    commune: 'Sikasso',
    phone: '+223 00 88 77 66',
    occupation: 'Chauffeur',
    maritalStatus: 'married',
    bloodGroup: 'A',
    rhesus: 'positive',
    coverage: {
      type: 'mutual',
      payer: 'Mutuelle des transporteurs',
      memberId: 'MUT-TR-5521',
      ratePercent: 75,
      verified: true,
    },
    medicalHistorySummary: 'HTA + diabète de type 2 — suivi chronique dense.',
  },
  {
    family: 'Kanté',
    given: ['Hawa'],
    gender: 'female',
    birthDate: '1988-07-09',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    village: 'Kati Coco',
    commune: 'Kati',
    phone: '+223 00 43 21 09',
    occupation: 'Enseignante',
    maritalStatus: 'married',
    bloodGroup: 'AB',
    rhesus: 'negative',
    coverage: {
      type: 'other',
      payer: 'Assurance scolaire',
      memberId: 'ASS-EDU-9901',
      ratePercent: 50,
    },
    medicalHistorySummary:
      'Diabète de type 1 depuis l’adolescence ; allergie aux β-lactamines ; un accouchement à terme (dossier fictif).',
  },
  {
    family: 'Sangaré',
    given: ['Adama'],
    gender: 'male',
    birthDate: '1968-11-30',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    village: 'Markala',
    commune: 'Ségou',
    phone: '+223 00 98 76 54',
    occupation: 'Cultivateur',
    maritalStatus: 'married',
    bloodGroup: 'O',
    rhesus: 'positive',
    coverage: { type: 'indigent', notes: 'Prise en charge sociale.' },
    medicalHistorySummary: 'Imagerie de suivi.',
  },
] as const

// ─────────────────────────────────────────────────────────────────────────────
// VOLUME generator (deterministic) — test the app with lots of data.
// `bulkPatientSeed(i)` produces a reproducible record for index `i`: same inputs → same outputs (no
// randomness), so loading is REPLAYABLE and the idempotence gate holds.
// ─────────────────────────────────────────────────────────────────────────────

const BULK_FAMILIES = [
  'Traoré',
  'Diarra',
  'Coulibaly',
  'Keïta',
  'Konaté',
  'Sidibé',
  'Cissé',
  'Touré',
  'Diallo',
  'Diop',
  'Doumbia',
  'Fofana',
  'Kanté',
  'Camara',
  'Sylla',
  'Bagayoko',
  'Dembélé',
  'Maïga',
  'Sangaré',
  'Koné',
] as const

/**
 * Every family name a CURATED or PROCEDURAL demo record can carry — the union of the hand-picked
 * {@link DEMO_PATIENTS} surnames and the {@link bulkPatientSeed} pool. It is the source of truth for the
 * ONE invariant the weighted-random background cohort must respect: a background patient must never share
 * a surname with a curated/procedural one. Without that, `getByText(/Konaté/).first()` in the demo
 * clinical-smoke e2e can land on a background Konaté (which has no prescription history) instead of the
 * showcase hero, and the prescriptions-history heading never renders. Derived, not hand-listed, so a new
 * curated surname is covered automatically; the background generator (`weightedCohort.ts`) draws from a
 * pool proven disjoint from this set (see `weightedCohort.test.ts`).
 */
export const DEMO_CURATED_FAMILY_NAMES: readonly string[] = [
  ...new Set<string>([...DEMO_PATIENTS.map((p) => p.family), ...BULK_FAMILIES]),
]

const BULK_GIVEN_F = [
  'Aminata',
  'Fatoumata',
  'Mariam',
  'Kadiatou',
  'Oumou',
  'Rokia',
  'Djénéba',
  'Assitan',
  'Bintou',
  'Awa',
  'Salimata',
  'Nana',
  'Hawa',
  'Ramata',
  'Fanta',
] as const
const BULK_GIVEN_M = [
  'Modibo',
  'Ibrahim',
  'Amadou',
  'Moussa',
  'Seydou',
  'Boubacar',
  'Adama',
  'Souleymane',
  'Bakary',
  'Yaya',
] as const
const BULK_PLACES: readonly (readonly [string, string])[] = [
  ['Kati Coco', 'Kati'],
  ['Kalabancoro', 'Kati'],
  ['Ségou centre', 'Ségou'],
  ['Sikasso Wayerma', 'Sikasso'],
  ['Demo Quartier V', 'Demo'],
  ['Niono', 'Ségou'],
  ['Bougouni', 'Sikasso'],
  ['Kolokani', 'Koulikoro'],
]
const BULK_COVERAGES: readonly (PatientCoverage | undefined)[] = [
  undefined,
  { type: 'amo', payer: 'CANAM', ratePercent: 70, directBilling: true },
  { type: 'mutual', payer: 'Mutuelle des travailleurs', ratePercent: 80, verified: true },
  { type: 'program', notes: 'Gratuité de programme.' },
  { type: 'indigent', notes: 'Prise en charge sociale.' },
  { type: 'other', payer: 'Assurance privée', ratePercent: 60, ceilingXof: 100000 },
]

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** DETERMINISTIC synthetic record for index `i` (procedural generation v3). */
export function bulkPatientSeed(i: number): DemoPatientSeed {
  const male = i % 7 === 0 // ~1 in 7 records is male
  const child = i % 13 === 0 // ~1 infant/child for pediatric pathways
  const family = BULK_FAMILIES[i % BULK_FAMILIES.length]
  const given = male ? BULK_GIVEN_M[i % BULK_GIVEN_M.length] : BULK_GIVEN_F[i % BULK_GIVEN_F.length]
  const [village, commune] = BULK_PLACES[i % BULK_PLACES.length]
  const year = child ? 2018 + (i % 7) : 1960 + (i % 50)
  const estimated = i % 5 === 0 && !child
  return {
    family,
    given: [given],
    gender: male ? 'male' : 'female',
    birthDate: `${year}-${pad2((i % 12) + 1)}-${pad2((i % 27) + 1)}`,
    birthDatePrecision: estimated ? 'year' : 'day',
    birthDateEstimated: estimated,
    birthDateRaw: estimated ? String(year) : undefined,
    village,
    commune,
    phone: `+223 00 ${70 + (i % 10)} ${pad2(i % 100)} ${pad2((i * 7) % 100)}`,
    maritalStatus: i % 2 === 0 ? 'married' : 'single',
    coverage: BULK_COVERAGES[i % BULK_COVERAGES.length],
  }
}
