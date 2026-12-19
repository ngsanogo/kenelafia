/**
 * Dense showcase journeys for the curated demo cohort (indices in `demoSeedContract`).
 */
import type { Encounter } from '@kenelafia/domain/entities'
import { openPregnancy } from '@/repo/pregnancy'
import { addDays, daysBetween } from '@/clinical/obstetric'
import { openLabor, completeDelivery, registerNewborn } from '@/repo/deliveries'
import { setMotherLink } from '@/repo/patientFamily'
import { saveObservation } from '@/repo/clinical'
import { mergePatients } from '@/repo/patients'
import { DEMO_MARKER } from '@kenelafia/domain/demoData'
import { seedPrescriptionCycle, seedVitalsScreening } from './demoClinicalPaths'
import { recordImmunization } from '@/repo/immunizations'
import { SHOWCASE_TEN, type DemoShowcaseTenDeps } from './demoSeedContract'
import { demoMay } from './demoPermission'

const PEV_SCHEDULE = [
  'BCG, VPO0, Hépatite B — à jour (PEV)',
  'Penta1, VPO1, Pneumo1 — à jour',
  'Penta2, VPO2, Pneumo2, ROTA2 — à jour',
  'Penta3, VPO3, Pneumo3, VPI — à jour',
  'RR1, VAA — rappel effectué',
  'RR2, DTC — calendrier PEV complet',
] as const

/**
 * Structured doses aligned with {@link PEV_SCHEDULE}.
 * Catalogue codes the product; rank is a separate field. Birth oral polio is unranked on purpose.
 */
const PEV_STRUCTURED: readonly (readonly { code: string; doseNumber?: number }[])[] = [
  [{ code: 'VAC-BCG', doseNumber: 1 }, { code: 'VAC-HEPB-NAISS', doseNumber: 1 }, { code: 'VAC-VPO' }],
  [
    { code: 'VAC-PENTA', doseNumber: 1 },
    { code: 'VAC-VPO', doseNumber: 1 },
    { code: 'VAC-PNEUMO', doseNumber: 1 },
  ],
  [
    { code: 'VAC-PENTA', doseNumber: 2 },
    { code: 'VAC-VPO', doseNumber: 2 },
    { code: 'VAC-PNEUMO', doseNumber: 2 },
    { code: 'VAC-ROTA', doseNumber: 2 },
  ],
  [
    { code: 'VAC-PENTA', doseNumber: 3 },
    { code: 'VAC-VPO', doseNumber: 3 },
    { code: 'VAC-PNEUMO', doseNumber: 3 },
    { code: 'VAC-VPI', doseNumber: 1 },
  ],
  [
    { code: 'VAC-RR', doseNumber: 1 },
    { code: 'VAC-FIEVRE-JAUNE', doseNumber: 1 },
  ],
  [{ code: 'VAC-RR', doseNumber: 2 }],
]

async function textObs(
  deps: DemoShowcaseTenDeps,
  enc: Encounter,
  conceptCode: string,
  value: string,
  pregnancyId?: string,
): Promise<void> {
  await saveObservation(
    deps.db,
    deps.repos,
    {
      encounterId: enc.id,
      patientId: enc.patientId,
      pregnancyId,
      conceptCode,
      value,
      effectiveDateTime: enc.periodStart,
    },
    deps.ctx,
  )
  deps.counters.observations++
}

async function cpnVat(
  deps: DemoShowcaseTenDeps,
  enc: Encounter,
  rank: 1 | 2 | 3 | 4,
  pregId: string,
): Promise<void> {
  const vat = `VAT${Math.min(rank + 1, 5)}` as 'VAT1' | 'VAT2' | 'VAT3' | 'VAT4' | 'VAT5'
  await saveObservation(
    deps.db,
    deps.repos,
    {
      encounterId: enc.id,
      patientId: enc.patientId,
      pregnancyId: pregId,
      conceptCode: 'vat-dose',
      value: vat,
      effectiveDateTime: enc.periodStart,
    },
    deps.ctx,
  )
  deps.counters.observations++
}

/** 40 weeks from the last menstrual period. */
const FULL_TERM_DAYS = 280

/** Seeds the dense showcase journeys. */
export async function seedShowcaseTen(deps: DemoShowcaseTenDeps): Promise<void> {
  const p = deps.patients
  const d = deps.counters
  const { db, repos, ctx, pharmacyStock, lines } = deps

  const konate = p[SHOWCASE_TEN.KONATE]

  // Her son Maïga's birth date is fixed in the curated records, so this pregnancy is dated from it,
  // at term: an LMP counted back from today would shorten the gestation by a day every day.
  const konateDelivery = p[SHOWCASE_TEN.MAIGA].birthDate
  const konateLmp = addDays(konateDelivery, -FULL_TERM_DAYS)
  const pastPreg = await openPregnancy(
    db,
    repos,
    konate.id,
    { lmp: konateLmp, gravida: 1, para: 0 },
    ctx,
  )
  d.pregnancies++
  await deps.seedCpnSeries(
    konate,
    pastPreg,
    daysBetween(konateLmp, deps.date(0)),
    { poidsStart: 58, taille: 164, taSysStart: 112, taDiaStart: 70, hbStart: 12 },
    4,
  )
  const konateLabor = await openLabor(
    db,
    repos,
    {
      patientId: konate.id,
      pregnancyId: pastPreg.id,
      laborOnset: 'spontaneous',
      laborOnsetAt: `${konateDelivery}T06:00:00.000Z`,
      fetalPresentation: 'céphalique',
      notes: 'Accouchement voie basse — Ibrahim Maïga.',
    },
    ctx,
  )
  await completeDelivery(
    db,
    repos,
    konateLabor.id,
    {
      deliveredAt: `${konateDelivery}T14:30:00.000Z`,
      deliveryMode: 'VOIE_BASSE_SPONTANEE',
      births: [
        {
          order: 1,
          outcome: 'live-birth',
          sex: 'male',
          birthWeightGrams: 3100,
          apgar1: 9,
          apgar5: 10,
          newbornPatientId: undefined,
        },
      ],
      placentaDelivery: 'spontaneous',
      estimatedBloodLossMl: 250,
      notes: 'Accouchement voie basse — Ibrahim Maïga (démo, lien mère-enfant).',
    },
    ctx,
  )
  // Maïga is already a curated patient — link rather than registerNewborn.
  await setMotherLink(repos, p[SHOWCASE_TEN.MAIGA].id, konate.id, ctx)
  await repos.deliveries.update(
    konateLabor.id,
    {
      births: [
        {
          order: 1,
          outcome: 'live-birth',
          sex: 'male',
          birthWeightGrams: 3100,
          apgar1: 9,
          apgar5: 10,
          newbornPatientId: p[SHOWCASE_TEN.MAIGA].id,
        },
      ],
    },
    ctx,
  )

  const pharyngEnc = await deps.visit(konate, 'MG', 'Médecine générale', -2200, { finish: true })
  await deps.vitals(pharyngEnc, deps.at(-2200), {
    poids: 61,
    taille: 165,
    'ta-systolique': 118,
    'ta-diastolique': 74,
    temperature: 38.2,
    pouls: 88,
  })
  await textObs(deps, pharyngEnc, 'motif-consultation', 'Angine / pharyngite aiguë')
  await deps.diagnosis(pharyngEnc, 'diagnostic-general', 'PHARYNGITE-AIGUE')
  await deps.history(pharyngEnc, 'atcd-medicaux-codes', ['ASTHME'])

  const htaEnc = await deps.visit(konate, 'MG', 'Médecine générale', -1800, { finish: true })
  await deps.vitals(htaEnc, deps.at(-1800), {
    poids: 63,
    taille: 165,
    'ta-systolique': 148,
    'ta-diastolique': 94,
    pouls: 82,
  })
  await deps.diagnosis(htaEnc, 'diagnostic-general', 'HTA-ESSENTIELLE')

  const asthmaEnc = await deps.visit(konate, 'MG', 'Médecine générale', -1650, { finish: true })
  await deps.vitals(asthmaEnc, deps.at(-1650), {
    poids: 62,
    taille: 165,
    'ta-systolique': 132,
    'ta-diastolique': 84,
    'frequence-respiratoire': 24,
    spo2: 94,
  })
  await deps.diagnosis(asthmaEnc, 'diagnostic-general', 'ASTHME')
  await textObs(
    deps,
    asthmaEnc,
    'examen-clinique',
    'Crise d’asthme modérée — sibilants bilatéraux, salbutamol nébulisé, amélioration.',
  )

  const chirEnc = await deps.visit(konate, 'CHIR', 'Consultation chirurgicale', -1600, { finish: true })
  await deps.vitals(chirEnc, deps.at(-1600), {
    poids: 62,
    taille: 165,
    'ta-systolique': 128,
    'ta-diastolique': 82,
    temperature: 38.4,
  })
  await deps.diagnosis(chirEnc, 'diagnostic-general', 'APPENDICITE-AIGUE')
  await deps.history(chirEnc, 'atcd-chirurgicaux-codes', ['APPENDICECTOMIE'])

  const preg0 = await openPregnancy(
    db,
    repos,
    konate.id,
    { lmp: deps.date(-240), gravida: 2, para: 1 },
    ctx,
  )
  d.pregnancies++
  const konateCpn = await deps.seedCpnSeries(
    konate,
    preg0,
    -240,
    {
      poidsStart: 62,
      taille: 165,
      taSysStart: 118,
      taDiaStart: 74,
      hbStart: 11.5,
      pathology: 'severe',
    },
    3,
  )
  for (let r = 0; r < konateCpn.length; r++) {
    await cpnVat(deps, konateCpn[r], (r + 1) as 1 | 2 | 3, preg0.id)
  }
  const [k1, , k3] = konateCpn
  await deps.history(k1, 'atcd-familiaux-codes', ['DIABETE_FAM', 'HTA_FAM'])
  await deps.diagnosis(k3, 'diagnostic-obstetrical', 'PREECLAMPSIE')
  const invK = await deps.invoice(konate, [lines.CONSULT_CPN, lines.ECHO], k3.id)
  await deps.pay(invK.id, 'cash', 3000)
  await deps.pay(invK.id, 'insurance-tp', 4000, 'PEC CANAM 2026-0451')
  await deps.consent(konate, 'research', 'permit')
  await deps.consent(konate, 'quality', 'permit')
  await deps.allergy(konate, 'PENICILLINE', { criticality: 'high', reaction: 'urticaire généralisée' })
  await deps.appointment(konate, 'cpn', deps.cpnDay(-240, 1), 'completed', k1.id)
  await deps.appointment(konate, 'cpn', deps.cpnDay(-240, 4), 'booked')
  await seedVitalsScreening(konate, deps, 2, -60, 90)

  // Diallo — two contacts, then nothing: she missed her third and the desk lists her to be called
  // back, by the product's own rule (no visit for 60 days), not by a word of the demo.
  const diallo = p[SHOWCASE_TEN.DIALLO]
  const preg1 = await openPregnancy(
    db,
    repos,
    diallo.id,
    { lmp: deps.date(-250), gravida: 3, para: 2 },
    ctx,
  )
  d.pregnancies++
  const dialloCpn = await deps.seedCpnSeries(
    diallo,
    preg1,
    -250,
    {
      poidsStart: 58,
      taille: 160,
      taSysStart: 110,
      taDiaStart: 70,
      hbStart: 11,
      pathology: 'anemia',
    },
    2,
  )
  for (let r = 0; r < dialloCpn.length; r++) {
    await cpnVat(deps, dialloCpn[r], (r + 1) as 1 | 2, preg1.id)
  }
  await deps.history(dialloCpn[0], 'atcd-medicaux-codes', ['ASTHME'])
  await deps.diagnosis(dialloCpn[1], 'diagnostic-obstetrical', 'ANEMIE-GROSSESSE')
  const invD = await deps.invoice(diallo, [lines.CONSULT_CPN])
  await deps.pay(invD.id, 'waiver', 1500, 'Gratuité CPN')
  await deps.consent(diallo, 'research', 'permit')
  await deps.allergy(diallo, 'ARACHIDE', { category: 'food', reactionSeverity: 'severe' })
  await deps.appointment(diallo, 'cpn', deps.cpnDay(-250, 3), 'no-show')

  const diarraVisits = await deps.seedMgFollowUp(p[SHOWCASE_TEN.DIARRA], 4, -14, 120, {
    poidsStart: 68,
    taille: 166,
    taSysStart: 118,
    taDiaStart: 76,
    taTrend: 'stable',
  })
  const encDup = await deps.visit(p[SHOWCASE_TEN.DIARRA_DUP], 'MG', 'Médecine générale', -30, {
    finish: true,
  })
  await deps.vitals(encDup, deps.at(-30), {
    poids: 70,
    taille: 168,
    'ta-systolique': 124,
    'ta-diastolique': 80,
  })
  const invDup = await deps.invoice(p[SHOWCASE_TEN.DIARRA_DUP], [lines.CONSULT_GEN], encDup.id)
  await deps.pay(invDup.id, 'cash', 2000)
  if (!deps.skipPatientMerge && demoMay(ctx, 'patient:merge')) {
    await mergePatients(db, repos, p[SHOWCASE_TEN.DIARRA].id, p[SHOWCASE_TEN.DIARRA_DUP].id, ctx)
    d.merged++
  }
  await deps.diagnosis(diarraVisits[2], 'diagnostic-general', 'RHINOPHARYNGITE')
  await deps.history(diarraVisits[0], 'atcd-medicaux-codes', ['ANEMIE_CHRONIQUE'])
  await deps.appointment(p[SHOWCASE_TEN.DIARRA], 'general-medicine', -7, 'no-show')
  await deps.invoice(p[SHOWCASE_TEN.DIARRA], [lines.CONSULT_GEN], diarraVisits[3].id)

  await deps.seedMgFollowUp(p[SHOWCASE_TEN.SIDIBE], 3, -45, 90, {
    poidsStart: 54,
    taille: 162,
    taSysStart: 110,
    taDiaStart: 70,
    taTrend: 'stable',
  })
  const sidibePalu = await deps.seedPaluEpisode(p[SHOWCASE_TEN.SIDIBE], -10, { poids: 55, taille: 162 })
  await deps.diagnosis(sidibePalu[0], 'diagnostic-general', 'PALUDISME')
  await deps.history(sidibePalu[0], 'atcd-medicaux-codes', ['ANEMIE_CHRONIQUE'])
  const invSid = await deps.invoice(p[SHOWCASE_TEN.SIDIBE], [lines.CONSULT_GEN], sidibePalu[0].id)
  await deps.pay(invSid.id, 'waiver', 2000, 'Attestation indigence')
  await deps.appointment(p[SHOWCASE_TEN.SIDIBE], 'general-medicine', -3, 'cancelled')

  const cisseVisits = await deps.seedMgFollowUp(p[SHOWCASE_TEN.CISSE], 5, -7, 180, {
    poidsStart: 64,
    taille: 164,
    taSysStart: 118,
    taDiaStart: 76,
    taTrend: 'rising',
  })
  await deps.allergy(p[SHOWCASE_TEN.CISSE], 'PENICILLINE', {
    criticality: 'high',
    reaction: 'œdème de Quincke',
  })
  await deps.history(cisseVisits[0], 'atcd-medicaux-codes', ['HTA_CHRONIQUE', 'DIABETE'])
  await deps.diagnosis(cisseVisits[1], 'diagnostic-general', 'HTA-ESSENTIELLE')
  await deps.diagnosis(cisseVisits[4], 'diagnostic-general', 'PALUDISME')
  await seedPrescriptionCycle(
    db,
    repos,
    ctx,
    p[SHOWCASE_TEN.CISSE],
    cisseVisits[2],
    'hta',
    pharmacyStock,
    cisseVisits[2].periodStart,
    d,
  )
  const invCisse = await deps.invoice(
    p[SHOWCASE_TEN.CISSE],
    [
      lines.CONSULT_GEN,
      {
        tariffCode: 'ACTE-PANSEMENT',
        label: 'Pansement simple',
        category: 'procedure',
        unitPriceXof: 1000,
        quantity: 1,
      },
    ],
    cisseVisits[4].id,
  )
  await deps.pay(invCisse.id, 'cash', 3000)

  const keita = p[SHOWCASE_TEN.KEITA]
  const pregKeita = await openPregnancy(
    db,
    repos,
    keita.id,
    { lmp: deps.date(-340), gravida: 4, para: 3, priorCesarean: true },
    ctx,
  )
  d.pregnancies++
  const keitaCpn = await deps.seedCpnSeries(
    keita,
    pregKeita,
    -340,
    {
      poidsStart: 72,
      taille: 170,
      taSysStart: 132,
      taDiaStart: 86,
      hbStart: 10.8,
      pathology: 'hta',
    },
    4,
  )
  for (const enc of keitaCpn) await cpnVat(deps, enc, 4, pregKeita.id)
  const keitaLabor = await openLabor(
    db,
    repos,
    {
      patientId: keita.id,
      pregnancyId: pregKeita.id,
      laborOnset: 'cesarean-before-labor',
      laborOnsetAt: deps.at(-25, 7),
      fetalPresentation: 'céphalique',
      notes: 'Césarienne programmée.',
    },
    ctx,
  )
  await completeDelivery(
    db,
    repos,
    keitaLabor.id,
    {
      deliveredAt: deps.at(-25, 10),
      deliveryMode: 'VOIE_HAUTE',
      births: [
        {
          order: 1,
          outcome: 'live-birth',
          sex: 'female',
          birthWeightGrams: 2950,
          apgar1: 8,
          apgar5: 9,
        },
      ],
      placentaDelivery: 'manual',
      estimatedBloodLossMl: 500,
      notes: 'Accouchement par césarienne, mère et enfant bien portants.',
    },
    ctx,
  )
  const keitaNewborn = await registerNewborn(
    db,
    repos,
    {
      deliveryId: keitaLabor.id,
      birthOrder: 1,
      family: keita.family,
      given: ['Awa'],
      gender: 'female',
      birthDate: deps.date(-25),
    },
    ctx,
  )
  // DEMO_MARKER so reload purge removes the newborn; without it one stacks per load.
  await repos.patients.update(keitaNewborn.newborn.id, { adminNotes: DEMO_MARKER }, ctx)
  deps.counters.newborns++
  const keitaPost = await deps.seedMgFollowUp(keita, 4, -18, 60, {
    poidsStart: 76,
    taille: 170,
    taSysStart: 148,
    taDiaStart: 96,
    taTrend: 'improving',
  })
  await deps.diagnosis(keitaCpn[3], 'diagnostic-obstetrical', 'HTA-GESTATIONNELLE')
  await deps.diagnosis(keitaPost[2], 'diagnostic-general', 'HTA-ESSENTIELLE')
  const invKeita = await deps.invoice(
    keita,
    [
      {
        tariffCode: 'CONSULT-SPEC',
        label: 'Consultation spécialisée',
        category: 'consultation',
        unitPriceXof: 5000,
        quantity: 1,
      },
    ],
    keitaPost[2].id,
  )
  await deps.pay(invKeita.id, 'mobile-money', 5000, 'MM-77120931')
  await deps.consent(keita, 'research', 'deny')
  await deps.appointment(keita, 'general-medicine', -18, 'completed', keitaPost[2].id)

  const tourePalu = await deps.seedPaluEpisode(p[SHOWCASE_TEN.TOURE], -2, { poids: 52, taille: 156 })
  await deps.diagnosis(tourePalu[0], 'diagnostic-general', 'PALUDISME')
  await deps.history(tourePalu[0], 'atcd-medicaux-codes', ['ANEMIE_CHRONIQUE'])
  const invTouré = await deps.invoice(
    p[SHOWCASE_TEN.TOURE],
    [
      lines.CONSULT_GEN,
      {
        tariffCode: 'EXAM-TDR-PALU',
        label: 'Test rapide malaria',
        category: 'investigation',
        unitPriceXof: 1000,
        quantity: 1,
      },
    ],
    tourePalu[0].id,
  )
  await deps.pay(invTouré.id, 'cash', 1500)
  await seedPrescriptionCycle(
    db,
    repos,
    ctx,
    p[SHOWCASE_TEN.TOURE],
    tourePalu[0],
    'palu',
    pharmacyStock,
    tourePalu[0].periodStart,
    d,
  )
  await deps.consent(p[SHOWCASE_TEN.TOURE], 'care', 'permit')

  const traore = p[SHOWCASE_TEN.TRAORE]
  const traoreVisits = await deps.seedMgFollowUp(traore, 4, -8, 120, {
    poidsStart: 74,
    taille: 176,
    taSysStart: 138,
    taDiaStart: 88,
    taTrend: 'improving',
  })
  await deps.diagnosis(traoreVisits[0], 'diagnostic-general', 'HTA-ESSENTIELLE')
  await deps.history(traoreVisits[0], 'atcd-medicaux-codes', ['HTA_CHRONIQUE'])
  const encChir = await deps.visit(traore, 'CHIR', 'Consultation chirurgicale', -3, { finish: true })
  await deps.vitals(encChir, deps.at(-3), {
    poids: 73,
    taille: 176,
    'ta-systolique': 128,
    'ta-diastolique': 82,
    temperature: 36.6,
  })
  await deps.diagnosis(encChir, 'diagnostic-general', 'APPENDICITE-AIGUE')
  const invA = await deps.invoice(
    traore,
    [
      lines.CONSULT_GEN,
      {
        tariffCode: 'ACTE-INJECTION',
        label: 'Injection',
        category: 'procedure',
        unitPriceXof: 500,
        quantity: 1,
      },
    ],
    traoreVisits[0].id,
  )
  await deps.pay(invA.id, 'cash', 2500)
  const invB = await deps.invoice(traore, [lines.CONSULT_GEN])
  const payB = (await deps.pay(invB.id, 'cash', 2000)) as { id: string }
  const { reversePayment, voidInvoice } = await import('@/repo/billing')
  // Reversal needs `billing:reverse` (admin); elevate so physician/cashier seeds still show it.
  const adminCtx = { ...ctx, role: 'ItAdmin' as const }
  await reversePayment(db, repos, payB.id, 'Erreur de caisse', adminCtx)
  d.payments++
  const invC = await deps.invoice(traore, [lines.CONSULT_GEN])
  await voidInvoice(db, repos, invC.id, 'Facture créée par erreur', ctx)
  await seedPrescriptionCycle(
    db,
    repos,
    ctx,
    traore,
    traoreVisits[3],
    'hta',
    pharmacyStock,
    traoreVisits[3].periodStart,
    d,
  )
  await deps.appointment(traore, 'general-medicine', 5, 'booked')

  const maiga = p[SHOWCASE_TEN.MAIGA]
  const maigaVisits = await deps.seedPedGrowth(maiga, 6, -14, 300, {
    poidsStart: 10.2,
    tailleStart: 82,
    ageMonthsStart: 14,
  })
  for (let i = 0; i < maigaVisits.length; i++) {
    const enc = maigaVisits[i]
    await textObs(deps, enc, 'statut-vaccinal', PEV_SCHEDULE[i] ?? PEV_SCHEDULE[PEV_SCHEDULE.length - 1])
    for (const dose of PEV_STRUCTURED[i] ?? []) {
      await recordImmunization(
        deps.db,
        deps.repos,
        {
          patientId: maiga.id,
          vaccineCode: dose.code,
          doseNumber: dose.doseNumber,
          administeredAt: enc.periodStart,
          encounterId: enc.id,
        },
        deps.ctx,
      )
    }
    if (i < 3) {
      await saveObservation(
        deps.db,
        deps.repos,
        {
          encounterId: enc.id,
          patientId: enc.patientId,
          conceptCode: 'perimetre-cranien',
          value: 44 + i * 0.8,
          effectiveDateTime: enc.periodStart,
        },
        deps.ctx,
      )
      deps.counters.observations++
    }
    if (i === 2) {
      await deps.diagnosis(enc, 'diagnostic-general', 'OTITE-MOYENNE-AIGUE')
      await textObs(deps, enc, 'conduite-a-tenir', 'Amoxicilline 7 j + contrôle J10.')
    }
    if (i === 5) {
      await deps.diagnosis(enc, 'diagnostic-general', 'EXAMEN-SANTE-ENFANT')
    }
  }
  const { prescribe } = await import('@/repo/prescriptions')
  const { dispensePrescriptionLine } = await import('@/repo/prescriptionDispensing')
  const otitisRx = await prescribe(
    db,
    repos,
    {
      patientId: maiga.id,
      encounterId: maigaVisits[2].id,
      prescribedAt: maigaVisits[2].periodStart,
      lines: [
        {
          code: 'AMOX-500',
          label: 'Amoxicilline 500 mg',
          dci: 'Amoxicilline',
          dosage: '40 mg/kg/j en 2 prises × 7 jours',
          quantity: 14,
          durationDays: 7,
        },
      ],
    },
    ctx,
  )
  d.prescriptions++
  if (pharmacyStock) {
    await dispensePrescriptionLine(
      db,
      repos,
      {
        prescriptionId: otitisRx.id,
        lineIndex: 0,
        stockItemId: pharmacyStock.amoxicillinId,
        quantity: 14,
      },
      ctx,
    )
    d.dispenses++
  }
  const invMaiga = await deps.invoice(maiga, [lines.CONSULT_GEN], maigaVisits[5].id)
  await deps.pay(invMaiga.id, 'cash', 2000)

  const diop = p[SHOWCASE_TEN.DIOP]
  const diopVisits = await deps.seedMgFollowUp(diop, 5, -30, 2400, {
    poidsStart: 58,
    taille: 168,
    taSysStart: 142,
    taDiaStart: 88,
    taTrend: 'stable',
  })
  await deps.history(diopVisits[0], 'atcd-medicaux-codes', ['HTA_CHRONIQUE', 'DIABETE'])
  await deps.history(diopVisits[0], 'atcd-chirurgicaux-codes', ['LAPAROTOMIE'])
  await deps.diagnosis(diopVisits[2], 'diagnostic-general', 'HTA-ESSENTIELLE')
  await seedVitalsScreening(diop, deps, 3, -120, 180)
  const encCancel = await deps.visit(diop, 'MG', 'Médecine générale', -1)
  await deps.vitals(encCancel, deps.at(-1), { poids: 57, 'ta-systolique': 138, 'ta-diastolique': 86 })
  const { cancelEncounter } = await import('@/repo/clinical')
  await cancelEncounter(db, repos, encCancel.id, ctx)
  await deps.consent(diop, 'care', 'permit')
}
