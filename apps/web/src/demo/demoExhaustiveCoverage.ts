/**
 * Demo v8 — EXHAUSTIVE coverage layer.
 *
 * OPTIONAL / SEPARATELY IMPORTABLE. The orchestrator (`demoSeed`) loads this module via dynamic
 * `import()` AFTER the showcase spine. Tests and tools may import `{ seedExhaustiveCoverage }`
 * directly. This file must NOT import `demoShowcaseTen` — only the shared contract
 * (`demoSeedContract`) for {@link SHOWCASE_TEN} / {@link DemoShowcaseTenDeps}.
 *
 * Goal: the demo is a test tool. With a small cohort, every product surface must be
 * exercised many times, including statuses and edge paths that the showcase heroes only hit once.
 *
 * EVENTS multiply, STATES vary. A visit, an invoice, an imaging order, a certificate or
 * an appointment is something that HAPPENS: repeating it {@link DEMO_EXHAUSTIVE_REPEAT} times per
 * patient is realistic and is what fills a worklist. A problem list, an allergy list or a delivery
 * outcome is a STATE: padding it to the same count would make every prevalence the analytics,
 * cohort and OMOP views compute read as 100%. States are therefore SPREAD across the cohort —
 * every value appears somewhere, no patient carries them all.
 *
 * NO SILENT SKIPS. An empty `catch` here is a delivered lie: a whole surface can go
 * missing while the seed reports success. Every conditional path below tests its precondition
 * explicitly and lets a genuine failure throw.
 *
 * 100% synthetic. Everything goes through real repos (RBAC, journal, seal).
 */
import type {
  CertificateFields,
  ImagingModality,
  InvoiceLine,
  ObservationValue,
  Patient,
} from '@kenelafia/domain/entities'
import { derivationProvenance } from '@/clinical/derivation'
import { GENERAL_FORM } from '@/clinical/generalForm'
import { PROCEDURE_CATALOG } from '@/clinical/procedureCatalog'
import { answeredConcepts, enteredAnswers, evaluateForm } from '@/forms/engine'
import {
  orderImaging,
  markImagesAcquired,
  recordImagingReport,
  cancelImagingOrder,
} from '@/repo/imaging'
import { finishEncounter, LABOR_ENCOUNTER_TYPE } from '@/repo/clinical'
import { openLabor, completeDelivery, registerNewborn } from '@/repo/deliveries'
import { openPregnancy, listPregnancies } from '@/repo/pregnancy'
import { createCertificateDraft, issueCertificate } from '@/repo/certificates'
import { enrollPatient, recordTransition } from '@/repo/programs'
import { recordProcedure } from '@/repo/procedures'
import { recordCondition, resolveCondition } from '@/repo/conditions'
import { saveFilledForm } from '@/repo/formResponse'
import { prescribe, cancelPrescription } from '@/repo/prescriptions'
import { createStockItem, listStockItems } from '@/repo/pharmacy'
import { recordImmunizationNotGiven } from '@/repo/immunizations'
import { addAttachment } from '@/repo/attachments'
import { recordConsent } from '@/repo/consent'
import { AllergyAlreadyActiveError, recordAllergy } from '@/repo/allergies'
import { createAppointment, updateAppointmentStatus } from '@/repo/appointments'
import { createInvoice, recordPayment } from '@/repo/billing'
import { DEMO_MARKER, isSeededDemoPatient } from '@kenelafia/domain/demoData'
import { seedPrescriptionCycle, type DemoPharmacyStock } from './demoClinicalPaths'
import { SHOWCASE_TEN, type DemoShowcaseTenDeps } from './demoSeedContract'
import { demoMay } from './demoPermission'

/** Target repetitions per applicable patient for each major EVENT surface. */
export const DEMO_EXHAUSTIVE_REPEAT = 6

/** What patients come for in this layer's visits: words a desk writes, not seed labels. */
export const EXHAUSTIVE_VISIT_REASONS: readonly string[] = [
  'Contrôle de tension',
  'Renouvellement d’ordonnance',
  'Fièvre depuis deux jours',
  'Douleurs abdominales',
  'Toux persistante',
  'Bilan annuel',
]

/** Youngest birth year still treated as an adult by this layer. */
const ADULT_BORN_BEFORE = 2010

/** Age below which a record gets post-natal follow-up rather than the adult surface multiplier. */
const NEONATE_MAX_AGE_DAYS = 90

/**
 * Full-term gestation, in weeks, used by `openPregnancy`'s `reportedDelivery` mode to reconstruct a
 * historical delivery's LMP; the result is marked `lmpCertain: false`, since it is a reconstruction,
 * not a measured LMP.
 */
const TERM_WEEKS = 39

/**
 * Imaging plan, with the body site each modality is actually performed on. `femaleOnly` keeps a
 * mammography from being ordered for a male patient: the screens the seed fills are read by
 * clinicians, and incoherent data there is worse than an empty list.
 */
const IMAGING_PLAN: readonly {
  modality: ImagingModality
  bodySite: string
  indication: string
  /** The examination as a report names it. */
  exam: string
  femaleOnly?: boolean
}[] = [
  {
    modality: 'radiography',
    bodySite: 'thorax',
    indication: 'Toux persistante depuis trois semaines',
    exam: 'Radiographie du thorax',
  },
  {
    modality: 'ultrasound',
    bodySite: 'abdomen',
    indication: 'Douleurs abdominales répétées',
    exam: 'Échographie de l’abdomen',
  },
  {
    modality: 'ct-scan',
    bodySite: 'crâne',
    indication: 'Céphalées inhabituelles',
    exam: 'Scanner du crâne',
  },
  {
    modality: 'mri',
    bodySite: 'rachis lombaire',
    indication: 'Lombalgie persistante',
    exam: 'IRM du rachis lombaire',
  },
  {
    modality: 'mammography',
    bodySite: 'seins',
    indication: 'Dépistage',
    exam: 'Mammographie des deux seins',
    femaleOnly: true,
  },
  {
    modality: 'other',
    bodySite: 'genou droit',
    indication: 'Douleur du genou droit',
    exam: 'Examen du genou droit',
  },
]

/**
 * Allergy variants — each exercises a different combination of criticality, verification status,
 * category and reaction severity. Every patient receives TWO of them (see {@link allergensFor}), so
 * the whole list is covered across the cohort without giving anyone six allergies.
 *
 * Latex uses its CATALOG code, not `AUTRE` + a free-text label: the catalogue has `LATEX`, and a demo
 * that free-texts a coded allergen teaches the wrong habit and never exercises the coded path.
 */
const ALLERGENS = [
  { code: 'PENICILLINE', over: { criticality: 'high' as const, reaction: 'urticaire' } },
  { code: 'ARACHIDE', over: { category: 'food' as const, reactionSeverity: 'severe' as const } },
  { code: 'LATEX', over: { category: 'environment' as const, criticality: 'low' as const } },
  {
    code: 'SULFAMIDES',
    over: {
      criticality: 'high' as const,
      reaction: 'rash',
      verificationStatus: 'confirmed' as const,
    },
  },
  {
    code: 'AINS',
    over: { verificationStatus: 'unconfirmed' as const, criticality: 'unable-to-assess' as const },
  },
  {
    code: 'AUTRE',
    over: {
      customLabel: 'Iode contrasté',
      category: 'other' as const,
      verificationStatus: 'refuted' as const,
    },
  },
] as const

/**
 * Chronic problems carried on the problem list, and acute reasons for an intercurrent visit. Split
 * because they behave differently: a chronic diagnosis is a STATE coded again at each follow-up; an
 * acute one is an EPISODE. Coding every diagnosis on every adult would make each condition's
 * prevalence read 100% in every cohort, SNIS and OMOP view.
 */
const CHRONIC_DIAGNOSES = ['HTA-ESSENTIELLE', 'ASTHME', 'DIABETE-TYPE-2'] as const
const ACUTE_DIAGNOSES = ['PALUDISME', 'RHINOPHARYNGITE', 'ANEMIE-FERRIPRIVE'] as const

/** Why the patient came, in the words of the visit's diagnosis. */
const VISIT_REASONS: Record<
  (typeof CHRONIC_DIAGNOSES)[number] | (typeof ACUTE_DIAGNOSES)[number],
  string
> = {
  'HTA-ESSENTIELLE': 'Contrôle de la tension',
  ASTHME: 'Contrôle de l’asthme',
  'DIABETE-TYPE-2': 'Contrôle de la glycémie',
  PALUDISME: 'Fièvre et maux de tête',
  RHINOPHARYNGITE: 'Nez qui coule et toux',
  'ANEMIE-FERRIPRIVE': 'Fatigue',
}

const APPT_STATUSES = ['booked', 'checked-in', 'completed', 'cancelled', 'no-show'] as const

const CONSULT_LINE: InvoiceLine = {
  tariffCode: 'CONSULT-GEN',
  label: 'Consultation de médecine générale',
  category: 'consultation',
  unitPriceXof: 2000,
  quantity: 1,
}

const PAYMENT_METHODS = ['cash', 'mobile-money', 'insurance-tp', 'waiver'] as const
const CONSENT_PURPOSES = ['research', 'care', 'quality', 'data-sharing'] as const

/** Named expired lot so the shelf shows an expiry warning. Also its own idempotency key. */
const EXPIRED_LOT_LABEL = 'Paracétamol 500 mg (lot expiré)'

/**
 * 1×1 PNG, as an `ArrayBuffer`: `addAttachment` takes that, not the `Uint8Array` view
 * `Uint8Array.from` returns — passing the view would store `toB64(view)` of the wrong shape.
 */
const TINY_PNG: ArrayBuffer = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
).buffer

export interface ExhaustiveCoverageExtras {
  imagingOrders: number
  deliveries: number
  certificates: number
  programEnrollments: number
  procedures: number
  conditions: number
  formResponses: number
}

export const EMPTY_EXHAUSTIVE_EXTRAS: ExhaustiveCoverageExtras = {
  imagingOrders: 0,
  deliveries: 0,
  certificates: 0,
  programEnrollments: 0,
  procedures: 0,
  conditions: 0,
  formResponses: 0,
}

/** Patients created by this layer that the caller must count as records (newborns). */
export interface ExhaustiveCoverageResult {
  newbornIds: string[]
  /** Ids of the patients this layer treated as the working cohort. */
  cohortIds: string[]
}

function isAdult(p: Patient): boolean {
  return Number(p.birthDate.slice(0, 4)) <= ADULT_BORN_BEFORE
}

/**
 * The demo cohort as it exists RIGHT NOW, read back through the repository — not the array the
 * caller collected at creation, since `seedShowcaseTen` merges the Diarra duplicate away and
 * soft-deletes it, so a creation-time snapshot still contains that tombstone. Restricted to records
 * carrying the synthetic marker: this layer must never write onto a real patient, whatever DB it is
 * pointed at.
 */
async function demoCohort(deps: DemoShowcaseTenDeps): Promise<Patient[]> {
  const active = await deps.repos.patients.listActive()
  return active
    .filter((p) => isSeededDemoPatient(p.adminNotes))
    .sort((a, b) => (a.readableId < b.readableId ? -1 : 1))
}

/** Two allergens per patient, offset so the six variants are all covered across the cohort. */
function allergensFor(patientIndex: number): (typeof ALLERGENS)[number][] {
  return [ALLERGENS[patientIndex % ALLERGENS.length], ALLERGENS[(patientIndex + 3) % ALLERGENS.length]]
}

/**
 * Six certificate variants covering all three templates AND all three fitness conclusions, written
 * as an explicit list (not derived from `i`) so every conclusion is actually reachable.
 */
function certificateVariants(startDate: string, endDate: string): readonly CertificateFields[] {
  return [
    { templateId: 'sick-leave', startDate, endDate },
    { templateId: 'attendance', presenceDate: startDate },
    { templateId: 'fitness', examinedOn: startDate, conclusion: 'fit' },
    { templateId: 'sick-leave', startDate, endDate },
    { templateId: 'fitness', examinedOn: startDate, conclusion: 'unfit' },
    {
      templateId: 'fitness',
      examinedOn: startDate,
      conclusion: 'fit-with-restrictions',
      restrictionsNote: 'Pas de port de charges > 5 kg',
    },
  ]
}

/** Seeds every missing surface + multiplies core EVENT paths to {@link DEMO_EXHAUSTIVE_REPEAT}. */
export async function seedExhaustiveCoverage(
  deps: DemoShowcaseTenDeps,
  extras: ExhaustiveCoverageExtras,
): Promise<ExhaustiveCoverageResult> {
  const { db, repos, ctx, pharmacyStock, at } = deps

  const newbornIds = await seedInLaborAndTwins(deps, extras)

  const cohort = await demoCohort(deps)
  const adults = cohort.filter(isAdult)
  const women = adults.filter((p) => p.gender === 'female')
  // ONE stillbirth in the whole cohort: the reporting packs need an example to render, not an
  // outcome on every woman.
  const stillbirthPatientId = women[0]?.id

  // Pregnancies opened above are enrolled too, so the labour-ward pair also carries a CPN pathway.
  await seedProgramPathways(deps, extras, cohort)
  await seedExpiredShelfLot(deps)

  for (let n = 0; n < adults.length; n++) {
    await multiplyPatientSurface(deps, adults[n], n, extras, pharmacyStock, { stillbirthPatientId })
  }

  await seedNeonatalFollowUp(deps, cohort)

  // Paediatrics: repeat immunisation refusal paths on Maïga (both documented reasons).
  const maiga = cohort.find((p) => p.id === deps.patients[SHOWCASE_TEN.MAIGA]?.id)
  if (maiga && demoMay(ctx, 'clinical:write')) {
    for (let i = 0; i < DEMO_EXHAUSTIVE_REPEAT; i++) {
      await recordImmunizationNotGiven(
        db,
        repos,
        {
          patientId: maiga.id,
          vaccineCode: 'VAC-FIEVRE-JAUNE',
          reason: i % 2 === 0 ? 'Contre-indication temporaire' : 'Stock indisponible',
          at: at(-400 - i * 30),
        },
        ctx,
      )
    }
  }

  return { newbornIds, cohortIds: cohort.map((p) => p.id) }
}

/**
 * Post-natal follow-up for the babies `registerNewborn` created: without it they are real Patient
 * records with an empty chart, growth curve and vaccination page, which also breaks the cohort-wide
 * invariant that every active record has ≥ 3 points on at least one chart. Three spaced paediatric
 * visits with rising weight and height, ending a few days ago, give the growth chart a real trend.
 */
async function seedNeonatalFollowUp(
  deps: DemoShowcaseTenDeps,
  cohort: readonly Patient[],
): Promise<void> {
  if (!demoMay(deps.ctx, 'clinical:write')) return
  const today = deps.date(0)
  for (const baby of cohort) {
    const ageDays = daysBetween(baby.birthDate, today)
    if (ageDays == null || ageDays > NEONATE_MAX_AGE_DAYS) continue
    // Last visit a few days ago, the series spanning most of the baby's life so far.
    const span = Math.max(6, ageDays - 8)
    await deps.seedPedGrowth(baby, 3, -4, span, {
      poidsStart: 3,
      tailleStart: 49,
      ageMonthsStart: 0,
    })
  }
}

function daysBetween(fromIso: string, toIso: string): number | null {
  const from = new Date(fromIso).getTime()
  const to = new Date(toIso).getTime()
  if (Number.isNaN(from) || Number.isNaN(to)) return null
  return Math.round((to - from) / (24 * 3600 * 1000))
}

async function seedProgramPathways(
  deps: DemoShowcaseTenDeps,
  extras: ExhaustiveCoverageExtras,
  cohort: readonly Patient[],
): Promise<void> {
  const { db, repos, ctx } = deps
  if (!demoMay(ctx, 'clinical:write')) return
  for (const patient of cohort) {
    // Indexed per patient (`[del+patientId]`) instead of decrypting every pregnancy at the site, and
    // scoped to the CURRENT cohort: a reload leaves the previous cohort's pregnancies active behind
    // their soft-deleted patients, and enrolling those would grow the pathway list on every load.
    for (const preg of await listPregnancies(db, repos, patient.id)) {
      const enrollment = await enrollPatient(
        db,
        repos,
        { patientId: patient.id, programId: 'cpn', subjectId: preg.id, enrolledAt: preg.lmp },
        ctx,
      )
      extras.programEnrollments++
      // Advance risk / VAT / TPI workflows so the pathway UI is never empty.
      await recordTransition(
        db,
        repos,
        {
          enrollmentId: enrollment.id,
          workflowCode: 'suivi',
          stateCode: preg.status === 'completed' ? 'accouchee' : 'suivie',
        },
        ctx,
      )
      await recordTransition(
        db,
        repos,
        {
          enrollmentId: enrollment.id,
          workflowCode: 'risque',
          stateCode: preg.status === 'ongoing' ? 'eleve' : 'bas',
        },
        ctx,
      )
      await recordTransition(
        db,
        repos,
        { enrollmentId: enrollment.id, workflowCode: 'vat', stateCode: 'vat-protegee' },
        ctx,
      )
      await recordTransition(
        db,
        repos,
        { enrollmentId: enrollment.id, workflowCode: 'tpi', stateCode: 'tpi-complet' },
        ctx,
      )
    }
  }
}

/**
 * Labour-ward board (in-labor) + twins + newborn registration — surfaces the Delivery entity, which
 * the showcase otherwise never exercises directly. Returns the newborn ids so the caller can count
 * them as records created: they are real Patient rows that appear in the record list.
 */
async function seedInLaborAndTwins(
  deps: DemoShowcaseTenDeps,
  extras: ExhaustiveCoverageExtras,
): Promise<string[]> {
  const { db, repos, ctx, patients, at, date, visit } = deps
  const coulibaly = patients[SHOWCASE_TEN.COULIBALY]
  const doumbia = patients[SHOWCASE_TEN.DOUMBIA]
  if (!coulibaly || !doumbia) return []

  // Coulibaly — near-term, OPEN labour (board).
  const pregLabor = await openPregnancy(
    db,
    repos,
    coulibaly.id,
    { lmp: date(-270), lmpCertain: true, gravida: 2, para: 1 },
    ctx,
  )
  deps.counters.pregnancies++
  const laborEnc = await visit(coulibaly, LABOR_ENCOUNTER_TYPE.code, LABOR_ENCOUNTER_TYPE.label, -1, {
    pregnancy: pregLabor,
    finish: false,
  })
  await openLabor(
    db,
    repos,
    {
      patientId: coulibaly.id,
      pregnancyId: pregLabor.id,
      encounterId: laborEnc.id,
      laborOnset: 'spontaneous',
      laborOnsetAt: at(-1, 6),
      fetalPresentation: 'céphalique',
      notes: 'Travail en cours — tableau salle de naissance.',
    },
    ctx,
  )
  extras.deliveries++

  // Doumbia — completed twin delivery + two newborns linked.
  const pregTwins = await openPregnancy(
    db,
    repos,
    doumbia.id,
    { lmp: date(-300), lmpCertain: true, gravida: 3, para: 1, fetuses: 2 },
    ctx,
  )
  deps.counters.pregnancies++
  const twinEnc = await visit(doumbia, LABOR_ENCOUNTER_TYPE.code, LABOR_ENCOUNTER_TYPE.label, -40, {
    pregnancy: pregTwins,
    finish: true,
  })
  const twinLabor = await openLabor(
    db,
    repos,
    {
      patientId: doumbia.id,
      pregnancyId: pregTwins.id,
      encounterId: twinEnc.id,
      laborOnset: 'induced',
      laborOnsetAt: at(-40, 4),
      fetalPresentation: 'céphalique',
    },
    ctx,
  )
  await completeDelivery(
    db,
    repos,
    twinLabor.id,
    {
      deliveredAt: at(-40, 11),
      deliveryMode: 'VOIE_BASSE_SPONTANEE',
      births: [
        {
          order: 1,
          outcome: 'live-birth',
          sex: 'female',
          birthWeightGrams: 2800,
          apgar1: 8,
          apgar5: 9,
        },
        {
          order: 2,
          outcome: 'live-birth',
          sex: 'male',
          birthWeightGrams: 2650,
          apgar1: 7,
          apgar5: 9,
        },
      ],
      episiotomy: true,
      perinealTear: 2,
      placentaDelivery: 'spontaneous',
      estimatedBloodLossMl: 350,
      notes: 'Jumeaux vivants.',
    },
    ctx,
  )
  extras.deliveries++

  const newborns: string[] = []
  for (const [order, given, gender] of [
    [1, 'Awa', 'female'],
    [2, 'Bakary', 'male'],
  ] as const) {
    const born = await registerNewborn(
      db,
      repos,
      {
        deliveryId: twinLabor.id,
        birthOrder: order,
        family: doumbia.family,
        given: [given],
        gender,
        birthDate: date(-40),
      },
      ctx,
    )
    // Mark newborns so the demo reload purge recognizes them (seed marker). Without
    // the marker they survive every purge and stack one cohort per reload.
    await repos.patients.update(born.newborn.id, { adminNotes: DEMO_MARKER }, ctx)
    newborns.push(born.newborn.id)
  }
  return newborns
}

/**
 * One named expired lot on the shelf, so the expiry warning has something to warn about. IDEMPOTENT
 * by label: `createStockItem` has no dedup of its own, so an unguarded call would add a duplicate
 * row on every reload.
 */
async function seedExpiredShelfLot(deps: DemoShowcaseTenDeps): Promise<void> {
  if (!demoMay(deps.ctx, 'pharmacy:write')) return
  const shelf = await listStockItems(deps.db, deps.repos)
  if (shelf.some((s) => s.label === EXPIRED_LOT_LABEL)) return
  await createStockItem(
    deps.db,
    deps.repos,
    {
      label: EXPIRED_LOT_LABEL,
      unit: 'comprimé',
      quantityOnHand: 40,
      batchNumber: 'PARA-EXPIRED-2024',
      expiryDate: '2024-12-31',
    },
    deps.ctx,
  )
  deps.counters.stockItems++
}

/**
 * The constants for visit `i` of patient `n`. The FORM is their only writer: `GENERAL_FORM` governs
 * poids / taille / ta-systolique / ta-diastolique / temperature / frequence-cardiaque, and
 * `saveFilledForm` CLEARS any governed concept its answers omit (deliberate — re-saving a form must
 * be able to remove a field), so a second writer recording the same concept would silently delete it.
 *
 * The direct `saveObservation` path stays exercised regardless, via `deps.diagnosis` and the
 * showcase's own constants. A second heart rate under `pouls` next to the form's
 * `frequence-cardiaque` would give one measurement two contradictory codes — a bad trade in data a
 * clinician reads.
 */
function formVitals(n: number, i: number): Record<string, ObservationValue> {
  return {
    poids: 58 + (n % 4) * 5 + (i % 5),
    taille: 160 + (n % 5) * 4,
    'ta-systolique': 118 + i * 2,
    'ta-diastolique': 74 + (i % 3),
    // Rounded on purpose: 36.6 + 0.2 is 36.800000000000004 in binary floating point, and that is what
    // would be stored, displayed, exported and eventually shown to a clinician.
    temperature: round1(36.6 + (i % 4) * 0.1),
    'frequence-cardiaque': 72 + i,
  }
}

function round1(v: number): number {
  return Math.round(v * 10) / 10
}

async function multiplyPatientSurface(
  deps: DemoShowcaseTenDeps,
  patient: Patient,
  n: number,
  extras: ExhaustiveCoverageExtras,
  pharmacyStock: DemoPharmacyStock | null,
  plan: { stillbirthPatientId?: string },
): Promise<void> {
  const { db, repos, ctx, at, visit, counters: d } = deps
  const isFemale = patient.gender === 'female'
  const procCodes = PROCEDURE_CATALOG.slice(0, DEMO_EXHAUSTIVE_REPEAT).map((p) => p.code)
  const imagingPlan = IMAGING_PLAN.filter((m) => isFemale || !m.femaleOnly)
  const allergens = allergensFor(n)

  // The patient's OWN chronic problem — coded at follow-up visits and carried on the problem list.
  const chronic = CHRONIC_DIAGNOSES[n % CHRONIC_DIAGNOSES.length]

  for (let i = 0; i < DEMO_EXHAUSTIVE_REPEAT; i++) {
    const day = -90 - i * 17
    // Open until the answers are written (saveFilledForm refuses a finished encounter), then
    // finished: a practice does not leave a visit open for months, and every chart would say so.
    const enc = await visit(patient, 'MG', 'Médecine générale', day, { finish: false })
    // Recorded further down, through the form and only through it — see `formVitals`. The height
    // is the one the seed already recorded for her, if any.
    const governed = await deps.settleHeight(patient.id, formVitals(n, i))

    // Follow-up visits code the chronic problem; the others an intercurrent acute episode.
    const visitDiagnosis = i % 2 === 0 ? chronic : ACUTE_DIAGNOSES[(n + i) % ACUTE_DIAGNOSES.length]
    await deps.diagnosis(enc, 'diagnostic-general', visitDiagnosis)

    // Imaging — all lifecycle statuses across the repeats.
    if (demoMay(ctx, 'imaging:write')) {
      const { modality, bodySite, indication, exam } = imagingPlan[i % imagingPlan.length]
      const order = await orderImaging(
        db,
        repos,
        {
          patientId: patient.id,
          encounterId: enc.id,
          modality,
          indication,
          bodySite,
          orderedAt: enc.periodStart,
        },
        ctx,
      )
      extras.imagingOrders++
      if (i === 1) {
        await markImagesAcquired(db, repos, order.id, ctx)
      } else if (i === 2) {
        await cancelImagingOrder(db, repos, order.id, ctx)
      } else if (i >= 3) {
        await markImagesAcquired(db, repos, order.id, ctx)
        if (demoMay(ctx, 'imaging:report')) {
          await recordImagingReport(
            db,
            repos,
            order.id,
            {
              findings: `${exam}, de qualité satisfaisante.`,
              conclusion: 'Pas d’anomalie urgente.',
            },
            ctx,
          )
        }
        await addAttachment(
          db,
          repos,
          {
            patientId: patient.id,
            encounterId: enc.id,
            title: exam,
            category: 'imaging',
            contentType: 'image/png',
            fileName: `demo-${modality}-${i}.png`,
            bytes: TINY_PNG,
            note: 'Pièce jointe imagerie synthétique',
          },
          ctx,
        )
      }
      // i === 0 stays `requested` — the imaging worklist needs a pending row.
    }

    // Prescriptions — the treatment arm follows the patient's own problem, and one gets cancelled.
    if (i === 1) {
      const rx = await prescribe(
        db,
        repos,
        {
          patientId: patient.id,
          encounterId: enc.id,
          prescribedAt: enc.periodStart,
          lines: [
            {
              code: 'PARA-500',
              label: 'Paracétamol 500 mg',
              dci: 'Paracétamol',
              dosage: '1 cp si douleur',
              quantity: 10,
            },
          ],
        },
        ctx,
      )
      d.prescriptions++
      await cancelPrescription(db, repos, rx.id, ctx)
    } else if (i % 2 === 0) {
      // Keyed on the PATIENT, not on `i`, so both the 'hta' and 'palu' arms are reachable.
      await seedPrescriptionCycle(
        db,
        repos,
        ctx,
        patient,
        enc,
        n % 2 === 0 ? 'hta' : 'palu',
        pharmacyStock,
        enc.periodStart,
        d,
        { fullDispense: i % 4 === 0 },
      )
    }

    // Performed acts.
    await recordProcedure(
      db,
      repos,
      {
        patientId: patient.id,
        encounterId: enc.id,
        code: procCodes[i] ?? 'ACT-PANSEMENT',
        performedAt: enc.periodStart,
        notes: `Acte #${i + 1}`,
      },
      ctx,
    )
    extras.procedures++

    // Problem list — the chronic problem once, plus one acute problem that later resolves. NOT one
    // per visit: six active diagnoses on every adult made every prevalence readout 100%.
    if (i === 0) {
      await recordCondition(
        db,
        repos,
        {
          patientId: patient.id,
          encounterId: enc.id,
          conceptCode: 'diagnostic-general',
          code: chronic,
          onsetDate: dateOnly(enc.periodStart),
          isPrimary: true,
        },
        ctx,
      )
      extras.conditions++
    }
    if (i === 2 && n % 2 === 0) {
      const acute = await recordCondition(
        db,
        repos,
        {
          patientId: patient.id,
          encounterId: enc.id,
          conceptCode: 'diagnostic-general',
          code: ACUTE_DIAGNOSES[n % ACUTE_DIAGNOSES.length],
          onsetDate: dateOnly(enc.periodStart),
        },
        ctx,
      )
      extras.conditions++
      await resolveCondition(db, repos, acute.id, ctx)
    }

    // Certificates — all three templates AND all three fitness conclusions, half issued.
    if (demoMay(ctx, 'certificate:write')) {
      const fields = certificateVariants(dateOnly(enc.periodStart), deps.date(day + 3 + i))[i]
      const draft = await createCertificateDraft(
        db,
        repos,
        {
          patientId: patient.id,
          encounterId: enc.id,
          templateId: fields.templateId,
          fields,
          notes: i % 2 === 0 ? undefined : 'Brouillon conservé',
        },
        ctx,
      )
      extras.certificates++
      if (i % 2 === 0) await issueCertificate(db, repos, draft.id, ctx)
    }

    // Form responses (the real form path, not raw observations) — see `formVitals` for why this
    // form must be the sole writer of the constants it governs.
    const formState = evaluateForm(
      GENERAL_FORM,
      {
        'motif-consultation': VISIT_REASONS[visitDiagnosis],
        'diagnostic-general': visitDiagnosis,
        ...governed,
        'examen-clinique': 'Examen clinique sans particularité.',
      },
      { today: dateOnly(enc.periodStart) },
    )
    await saveFilledForm(
      db,
      repos,
      {
        formDef: GENERAL_FORM,
        patientId: patient.id,
        encounterId: enc.id,
        answers: enteredAnswers(GENERAL_FORM, formState),
        answered: answeredConcepts(GENERAL_FORM, formState),
        effectiveDateTime: enc.periodStart,
        derivationProvenance,
        status: 'completed',
      },
      ctx,
    )
    extras.formResponses++
    await finishEncounter(db, repos, enc.id, enc.periodStart, ctx)

    // Appointments — all statuses repeatedly. A still-`booked` slot is placed in the FUTURE: an
    // agenda whose only open appointments are three months old shows nothing to prepare for.
    const status = APPT_STATUSES[i % APPT_STATUSES.length]
    const appt = await createAppointment(
      db,
      repos,
      {
        patientId: patient.id,
        programId: 'general-medicine',
        scheduledStart: at(status === 'booked' ? 2 + i + (n % 5) : day + 2 + i),
        reason: EXHAUSTIVE_VISIT_REASONS[i % EXHAUSTIVE_VISIT_REASONS.length],
      },
      ctx,
    )
    d.appointments++
    if (status !== 'booked') {
      await updateAppointmentStatus(db, repos, appt.id, status, ctx, enc.id)
    }

    // Billing variants — one visit is left PARTIALLY paid on purpose (outstanding-balance screens).
    const inv = await createInvoice(
      db,
      repos,
      {
        patientId: patient.id,
        encounterId: enc.id,
        lines: [CONSULT_LINE],
        coverage: patient.coverage,
      },
      ctx,
    )
    d.invoices++
    const method = PAYMENT_METHODS[i % PAYMENT_METHODS.length]
    await recordPayment(
      db,
      repos,
      {
        invoiceId: inv.id,
        method,
        amountXof: i === 3 ? 1000 : 2000,
        // References as a desk types them: an operator's transaction id, an insurer's agreement
        // number, the reason for a waiver.
        reference:
          method === 'mobile-money'
            ? `OM${String(4815 + i * 37).padStart(6, '0')}`
            : method === 'insurance-tp'
              ? `PEC-2026-${String(120 + i).padStart(4, '0')}`
              : method === 'waiver'
                ? 'Indigence attestée par le service social'
                : undefined,
      },
      ctx,
    )
    d.payments++

    // Consents — all purposes, with a refusal on research so both decisions exist.
    const purpose = CONSENT_PURPOSES[i % CONSENT_PURPOSES.length]
    await recordConsent(
      db,
      repos,
      {
        patientId: patient.id,
        purpose,
        decision: i % 5 === 0 ? 'deny' : 'permit',
        studyId: purpose === 'research' ? `STUDY-DEMO-${(i % 3) + 1}` : undefined,
        note: 'Recueilli à l’accueil, expliqué au patient',
      },
      ctx,
    )
    d.consents++

    // Allergies — TWO per patient (see `allergensFor`), recorded on the first visits. Every allergen
    // code used is in the catalogue and every `AUTRE` carries its label; the one refusal left is an
    // allergen an earlier layer already gave this patient, which the record keeps once.
    if (i < allergens.length) {
      const allergen = allergens[i]
      try {
        await recordAllergy(
          db,
          repos,
          { patientId: patient.id, allergenCode: allergen.code, ...allergen.over },
          ctx,
        )
        d.allergies++
      } catch (e) {
        if (!(e instanceof AllergyAlreadyActiveError)) throw e
      }
    }
  }

  // Extra completed deliveries for depth in the obstetric history.
  if (isFemale && demoMay(ctx, 'clinical:write')) {
    await seedHistoricalDeliveries(deps, patient, extras, {
      stillbirth: patient.id === plan.stillbirthPatientId,
    })
  }
}

/**
 * Past births, recorded two ways because the product supports two:
 *
 * 1. A delivery the facility attended — certain LMP, a real `Delivery` row, `openLabor` →
 *    `completeDelivery`. Requires no ongoing pregnancy (the single-ongoing invariant), so it is
 *    skipped for a woman who is currently pregnant — checked, not caught.
 * 2. A delivery the patient REPORTS with no card — `openPregnancy`'s `reportedDelivery` mode
 *    reconstructs the LMP from (date, weeks reached), marks it `lmpCertain: false`, and opens the
 *    pregnancy already `completed`, so it neither conflicts with nor displaces an ongoing one.
 */
async function seedHistoricalDeliveries(
  deps: DemoShowcaseTenDeps,
  patient: Patient,
  extras: ExhaustiveCoverageExtras,
  opts: { stillbirth: boolean },
): Promise<void> {
  const { db, repos, ctx, at, date } = deps
  const pregnancies = await listPregnancies(db, repos, patient.id)
  const hasOngoing = pregnancies.some((p) => p.status === 'ongoing')
  const priorBirths = pregnancies.length

  // 1) Facility-attended birth, three years ago — full Delivery write path.
  if (!hasOngoing) {
    const deliveryDelta = -3 * 365
    const preg = await openPregnancy(
      db,
      repos,
      patient.id,
      {
        lmp: date(deliveryDelta - TERM_WEEKS * 7),
        lmpCertain: true,
        gravida: priorBirths + 1,
        para: priorBirths,
      },
      ctx,
    )
    deps.counters.pregnancies++
    const labor = await openLabor(
      db,
      repos,
      {
        patientId: patient.id,
        pregnancyId: preg.id,
        laborOnset: 'spontaneous',
        laborOnsetAt: at(deliveryDelta, 5),
      },
      ctx,
    )
    await completeDelivery(
      db,
      repos,
      labor.id,
      {
        deliveredAt: at(deliveryDelta, 14),
        deliveryMode: 'VOIE_BASSE_SPONTANEE',
        births: [
          {
            order: 1,
            outcome: 'live-birth',
            sex: 'female',
            birthWeightGrams: 3050,
            apgar1: 8,
            apgar5: 10,
          },
        ],
        placentaDelivery: 'spontaneous',
        estimatedBloodLossMl: 250,
        notes: 'Accouchement en structure, historique.',
      },
      ctx,
    )
    extras.deliveries++
  }

  // 2) Retrospective entry: a birth four years ago the patient reports, no facility record.
  const reportedDelta = -4 * 365
  await openPregnancy(
    db,
    repos,
    patient.id,
    {
      reportedDelivery: {
        deliveryDate: date(reportedDelta),
        weeksAtDelivery: opts.stillbirth ? 34 : TERM_WEEKS,
      },
      gravida: priorBirths + 2,
      para: priorBirths + 1,
      // One stillbirth in the whole cohort, carried in the obstetric history where the reporting
      // packs read it.
      stillbirths: opts.stillbirth ? 1 : undefined,
    },
    ctx,
  )
  deps.counters.pregnancies++
}

function dateOnly(iso: string): string {
  return iso.slice(0, 10)
}
