/**
 * Coherent family-dossier narrative for the curated demo (open-EHR demo inspiration).
 *
 * Source of the *story shape*: the publicly documented GNU Health Zenon-Betz demo family
 * (fictitious characters for training — docs.gnuhealth.org). Remapped here to West-Africa
 * ambulatory care with Kenelafia local codes and Mali names.
 *
 * What we deliberately do **not** ship:
 * - GNU Health / OpenEMR PostgreSQL or SQL dumps (GPL) — would contaminate this MIT tree.
 * - OpenMRS "large demo" SQL — de-identified records from real implementations, not synthetic;
 *   health-data rules forbid real (even anonymised) patient data in the product.
 * - data.gouv.fr Transparence-Santé and similar — personal or restricted reuse; not chart rows.
 * - ICD-10 / SNOMED identifiers that appear in those corpora (ADR 0012).
 *
 * OpenMRS Reference Application *algorithmic* demo patients and OpenEMR's fictional portal
 * patients (Phil1 / Susan2) informed the density of visits and external treatments only.
 */
import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import { openPregnancy, closePregnancy } from '@/repo/pregnancy'
import { recordCondition } from '@/repo/conditions'
import {
  MedicationStatementAlreadyActiveError,
  recordMedicationStatement,
} from '@/repo/medicationStatements'
import { AllergyAlreadyActiveError, recordAllergy } from '@/repo/allergies'
import { saveObservation } from '@/repo/clinical'
import { SHOWCASE_TEN, type DemoShowcaseTenDeps } from './demoSeedContract'
import { demoMay } from './demoPermission'

/** Stable household key for the teacher-centred family unit (deterministic across reloads). */
const DEMO_TEACHER_HOUSEHOLD_ID = '7c3e9a10-2f4b-4d8e-9a61-0b5c8d2e1f30'

async function ensureAllergy(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  patientId: string,
  allergenCode: string,
  over: { criticality?: 'high' | 'low'; reaction?: string },
): Promise<boolean> {
  try {
    await recordAllergy(db, repos, { patientId, allergenCode, ...over }, ctx)
    return true
  } catch (err) {
    if (err instanceof AllergyAlreadyActiveError) return false
    throw err
  }
}

async function ensureExternal(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  input: Parameters<typeof recordMedicationStatement>[2],
): Promise<boolean> {
  try {
    await recordMedicationStatement(db, repos, input, ctx)
    return true
  } catch (err) {
    if (err instanceof MedicationStatementAlreadyActiveError) return false
    throw err
  }
}

/**
 * Grafts the teacher-centred longitudinal dossier (Kanté) and a shared household with Traoré
 * (spouse-like household head for dwelling UI). Idempotent on allergies and external treatments.
 */
export async function seedFamilyNarrative(deps: DemoShowcaseTenDeps): Promise<{
  allergies: number
  conditions: number
  medicationStatements: number
  pregnancies: number
  observations: number
}> {
  const out = {
    allergies: 0,
    conditions: 0,
    medicationStatements: 0,
    pregnancies: 0,
    observations: 0,
  }
  if (!demoMay(deps.ctx, 'clinical:write')) return out

  const { db, repos, ctx, patients: p } = deps
  const kante = p[SHOWCASE_TEN.KANTE]
  const traore = p[SHOWCASE_TEN.TRAORE]
  if (!kante) return out

  // Household + dwelling (GNU Health "domiciliary unit" idea — comfortable urban housing).
  await repos.patients.update(
    kante.id,
    {
      householdId: DEMO_TEACHER_HOUSEHOLD_ID,
      householdHead: true,
      maritalStatus: 'married',
      medicalHistorySummary:
        'Diabète de type 1 depuis l’adolescence — schéma insulinique ; allergie aux β-lactamines ; un accouchement à terme.',
      housing: {
        wallMaterial: 'concrete',
        roofType: 'tile',
        waterAccess: 'onsite',
        electricityAccess: 'onsite',
        sanitationAccess: 'onsite',
      },
    },
    ctx,
  )
  if (traore) {
    await repos.patients.update(
      traore.id,
      {
        householdId: DEMO_TEACHER_HOUSEHOLD_ID,
        householdHead: false,
        medicalHistorySummary: traore.medicalHistorySummary
          ? `${traore.medicalHistorySummary} — ménage partagé (démo).`
          : 'Ménage partagé avec Hawa Kanté (démo).',
      },
      ctx,
    )
  }

  // β-lactam hypersensitivity (Ana Betz allergy, local allergen code).
  if (
    await ensureAllergy(db, repos, ctx, kante.id, 'PENICILLINE', {
      criticality: 'high',
      reaction: 'urticaire et dyspnée — β-lactamines',
    })
  ) {
    out.allergies++
  }

  // Type 1 diabetes since youth + insulin from another facility (no catalogue insulin code).
  const visits = await deps.seedMgFollowUp(kante, 4, -45, 720, {
    poidsStart: 62,
    taille: 168,
    taSysStart: 118,
    taDiaStart: 74,
    taTrend: 'stable',
  })
  await deps.diagnosis(visits[0], 'diagnostic-general', 'DIABETE-TYPE-1')
  await deps.diagnosis(visits[2], 'diagnostic-general', 'DIABETE-TYPE-1')
  await deps.history(visits[0], 'atcd-medicaux-codes', ['DIABETE'])
  await deps.history(visits[0], 'atcd-familiaux-codes', ['HTA_FAM', 'DIABETE_FAM'])

  for (let i = 0; i < visits.length; i++) {
    const enc = visits[i]
    await saveObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId: kante.id,
        conceptCode: 'glycemie-jeun',
        value: Math.round((1.05 + (i % 3) * 0.08) * 100) / 100,
        effectiveDateTime: enc.periodStart,
      },
      ctx,
    )
    out.observations++
  }

  await recordCondition(
    db,
    repos,
    {
      patientId: kante.id,
      encounterId: visits[0].id,
      conceptCode: 'diagnostic-general',
      code: 'DIABETE-TYPE-1',
      onsetDate: '2003-11-10',
      isPrimary: true,
      notes: 'Diabète de type 1 — suivi au long cours (dossier fictif de démonstration).',
    },
    ctx,
  )
  out.conditions++

  if (
    await ensureExternal(db, repos, ctx, {
      patientId: kante.id,
      source: 'other-prescriber',
      label: 'Insuline (schéma basal-bolus)',
      dci: 'Insuline',
      dosage: 'Selon carnet — doses ajustées à domicile',
      sourceDetail: 'Prescrite au centre de diabétologie — renouvellement',
      encounterId: visits[0].id,
    })
  ) {
    out.medicationStatements++
  }

  // Obstetric G1P1 — completed term birth (Matt in GNU Health; here a closed pregnancy only,
  // no extra Patient row so DEMO_SEEDED_RECORDS stays exact).
  const preg = await openPregnancy(
    db,
    repos,
    kante.id,
    {
      lmp: deps.date(-2000),
      gravida: 1,
      para: 0,
      livingChildren: 0,
      termBirths: 0,
    },
    ctx,
  )
  out.pregnancies++
  const cpn = await deps.seedCpnSeries(
    kante,
    preg,
    -2000,
    {
      poidsStart: 60,
      taille: 168,
      taSysStart: 112,
      taDiaStart: 70,
      hbStart: 11.8,
    },
    4,
  )
  await deps.diagnosis(cpn[3], 'diagnostic-obstetrical', 'GROSSESSE-NORMALE')
  await closePregnancy(
    db,
    repos,
    preg.id,
    {
      outcome: 'completed',
      deliveryDate: deps.date(-1720),
      deliveryMode: 'VOIE_BASSE_SPONTANEE',
      deliveryOutcome: 'live-birth',
      deliveryNotes: 'Accouchement voie basse à terme — enfant vivant (dossier fictif).',
    },
    ctx,
  )

  // Lifestyle note on the latest visit (ex-smoker in the source narrative — free text only).
  await saveObservation(
    db,
    repos,
    {
      encounterId: visits[visits.length - 1].id,
      patientId: kante.id,
      conceptCode: 'examen-clinique',
      value:
        'Ancienne fumeuse sevrée ; pas de toxiques ; port du casque en deux-roues — mode de vie noté en consultation.',
      effectiveDateTime: visits[visits.length - 1].periodStart,
    },
    ctx,
  )
  out.observations++

  deps.counters.allergies += out.allergies
  deps.counters.conditions += out.conditions
  deps.counters.pregnancies += out.pregnancies
  deps.counters.observations += out.observations
  return out
}
