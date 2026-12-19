/**
 * Longitudinal chronic-care density for the curated showcase (Synthea-style timelines).
 *
 * Why this exists instead of shipping Synthea or SMART-on-FHIR sample files:
 * - The chart is Kenelafia entities, not a FHIR store (ARCHITECTURE.md).
 * - Synthea and most public samples carry ICD-10 / SNOMED identifiers the public tree must not
 *   redistribute (ADR 0012, NOTICE).
 * - Default Synthea modules are US primary care; this product's demo is West-Africa ambulatory
 *   (malaria, ANC, PEV, CFA, local names and villages).
 *
 * The seed therefore stays 100 % synthetic and handwritten, with local diagnosis and catalogue
 * codes, while matching the *shape* of an open synthetic generator: multi-year chronic follow-up,
 * problem list, external treatments, and trending labs — so a clinician walking the demo sees
 * dossiers that feel lived-in, not empty stubs.
 */
import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import type { Encounter, Patient } from '@kenelafia/domain/entities'
import { saveObservation } from '@/repo/clinical'
import { recordCondition } from '@/repo/conditions'
import {
  MedicationStatementAlreadyActiveError,
  recordMedicationStatement,
} from '@/repo/medicationStatements'
import { prescribe } from '@/repo/prescriptions'
import { SHOWCASE_TEN, type DemoShowcaseTenDeps } from './demoSeedContract'
import { demoMay } from './demoPermission'

/** Fasting glucose (g/L) trend for a controlled type-2 follow-up. */
const GLYCEMIE_TREND_G_L = [1.42, 1.28, 1.18, 1.12, 1.08] as const

async function ensureExternalTreatment(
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

async function glycemieSeries(
  deps: DemoShowcaseTenDeps,
  patient: Patient,
  encounters: readonly Encounter[],
): Promise<number> {
  let n = 0
  const { db, repos, ctx } = deps
  for (let i = 0; i < encounters.length; i++) {
    const enc = encounters[i]
    const value = GLYCEMIE_TREND_G_L[Math.min(i, GLYCEMIE_TREND_G_L.length - 1)]
    await saveObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId: patient.id,
        conceptCode: 'glycemie-jeun',
        value,
        effectiveDateTime: enc.periodStart,
      },
      ctx,
    )
    n++
  }
  return n
}

/**
 * Grafts chronic-care depth onto the showcase patients who already carry HTA / diabetes / asthma
 * stories. Safe to call after the exhaustive layer: statements are deduped; extra conditions are
 * comorbid entries a real chart would keep.
 */
export async function seedChronicEnrichment(deps: DemoShowcaseTenDeps): Promise<{
  medicationStatements: number
  conditions: number
  observations: number
  prescriptions: number
}> {
  const out = { medicationStatements: 0, conditions: 0, observations: 0, prescriptions: 0 }
  if (!demoMay(deps.ctx, 'clinical:write')) return out

  const { db, repos, ctx, patients: p } = deps
  const diop = p[SHOWCASE_TEN.DIOP]
  const camara = p[SHOWCASE_TEN.CAMARA]
  const cisse = p[SHOWCASE_TEN.CISSE]
  const traore = p[SHOWCASE_TEN.TRAORE]
  const konate = p[SHOWCASE_TEN.KONATE]
  const sangare = p[SHOWCASE_TEN.SANGARE]

  // Diop — geriatric HTA + diabetes archive: problem list, external metformin, trending glycaemia.
  if (diop) {
    const diopVisits = await deps.seedMgFollowUp(diop, 5, -400, 900, {
      poidsStart: 57,
      taille: 168,
      taSysStart: 146,
      taDiaStart: 90,
      taTrend: 'improving',
    })
    await deps.diagnosis(diopVisits[0], 'diagnostic-general', 'DIABETE-TYPE-2')
    await deps.diagnosis(diopVisits[2], 'diagnostic-general', 'DIABETE-TYPE-2')
    await deps.diagnosis(diopVisits[4], 'diagnostic-general', 'HTA-ESSENTIELLE')
    out.observations += await glycemieSeries(deps, diop, diopVisits)

    await recordCondition(
      db,
      repos,
      {
        patientId: diop.id,
        encounterId: diopVisits[0].id,
        conceptCode: 'diagnostic-general',
        code: 'DIABETE-TYPE-2',
        onsetDate: deps.date(-2200),
        isPrimary: true,
        notes: 'Diabète de type 2 — suivi au centre de santé de référence (synthétique).',
      },
      ctx,
    )
    out.conditions++
    await recordCondition(
      db,
      repos,
      {
        patientId: diop.id,
        encounterId: diopVisits[0].id,
        conceptCode: 'diagnostic-general',
        code: 'HTA-ESSENTIELLE',
        onsetDate: deps.date(-2800),
        isPrimary: false,
      },
      ctx,
    )
    out.conditions++

    if (
      await ensureExternalTreatment(db, repos, ctx, {
        patientId: diop.id,
        source: 'other-prescriber',
        code: 'METFORMINE-500',
        label: 'Metformine 500 mg',
        dci: 'Metformine',
        dosage: '1 comprimé matin et soir',
        sourceDetail: 'Ordonnance du CSRéf — renouvellement habituel',
        encounterId: diopVisits[0].id,
      })
    ) {
      out.medicationStatements++
    }
    if (
      await ensureExternalTreatment(db, repos, ctx, {
        patientId: diop.id,
        source: 'other-prescriber',
        code: 'AMLODIPINE-5',
        label: 'Amlodipine 5 mg',
        dci: 'Amlodipine',
        dosage: '1 comprimé le matin',
        sourceDetail: 'Traitement antihypertenseur au long cours',
        encounterId: diopVisits[0].id,
      })
    ) {
      out.medicationStatements++
    }

    await prescribe(
      db,
      repos,
      {
        patientId: diop.id,
        encounterId: diopVisits[4].id,
        prescribedAt: diopVisits[4].periodStart,
        lines: [
          {
            code: 'METFORMINE-500',
            label: 'Metformine 500 mg',
            dci: 'Metformine',
            dosage: '1 comprimé matin et soir × 30 jours',
            quantity: 60,
          },
          {
            code: 'AMLODIPINE-5',
            label: 'Amlodipine 5 mg',
            dci: 'Amlodipine',
            dosage: '1 comprimé le matin × 30 jours',
            quantity: 30,
          },
        ],
      },
      ctx,
    )
    out.prescriptions++
  }

  // Camara — working-age HTA + diabetes: dense follow-up the till and Rx screens show first.
  if (camara) {
    const visits = await deps.seedMgFollowUp(camara, 6, -20, 540, {
      poidsStart: 82,
      taille: 178,
      taSysStart: 152,
      taDiaStart: 96,
      taTrend: 'improving',
    })
    for (let i = 0; i < visits.length; i++) {
      await deps.diagnosis(
        visits[i],
        'diagnostic-general',
        i % 2 === 0 ? 'DIABETE-TYPE-2' : 'HTA-ESSENTIELLE',
      )
    }
    out.observations += await glycemieSeries(deps, camara, visits)
    await deps.history(visits[0], 'atcd-medicaux-codes', ['HTA_CHRONIQUE', 'DIABETE'])
    await recordCondition(
      db,
      repos,
      {
        patientId: camara.id,
        encounterId: visits[0].id,
        conceptCode: 'diagnostic-general',
        code: 'HTA-ESSENTIELLE',
        onsetDate: deps.date(-1100),
        isPrimary: true,
      },
      ctx,
    )
    out.conditions++
    await recordCondition(
      db,
      repos,
      {
        patientId: camara.id,
        encounterId: visits[1].id,
        conceptCode: 'diagnostic-general',
        code: 'DIABETE-TYPE-2',
        onsetDate: deps.date(-800),
        isPrimary: false,
      },
      ctx,
    )
    out.conditions++
    if (
      await ensureExternalTreatment(db, repos, ctx, {
        patientId: camara.id,
        source: 'self-medication',
        code: 'PARA-500',
        label: 'Paracétamol 500 mg',
        dci: 'Paracétamol',
        dosage: '1 à 2 comprimés si céphalées',
        sourceDetail: 'Achat en officine sans ordonnance',
      })
    ) {
      out.medicationStatements++
    }
    if (
      await ensureExternalTreatment(db, repos, ctx, {
        patientId: camara.id,
        source: 'other-prescriber',
        code: 'METFORMINE-500',
        label: 'Metformine 500 mg',
        dci: 'Metformine',
        dosage: '1 comprimé au repas du soir',
        sourceDetail: 'Prescrit au CHU, renouvelé ici',
        encounterId: visits[0].id,
      })
    ) {
      out.medicationStatements++
    }
  }

  // Cissé — known HTA + penicillin allergy: long-course amlodipine from another prescriber.
  if (cisse) {
    if (
      await ensureExternalTreatment(db, repos, ctx, {
        patientId: cisse.id,
        source: 'other-prescriber',
        code: 'AMLODIPINE-5',
        label: 'Amlodipine 5 mg',
        dci: 'Amlodipine',
        dosage: '1 comprimé le matin',
        sourceDetail: 'Suivi HTA débuté ailleurs',
      })
    ) {
      out.medicationStatements++
    }
  }

  // Traoré — cultivator with HTA: problem list + external amlodipine before the local Rx cycle.
  if (traore) {
    await recordCondition(
      db,
      repos,
      {
        patientId: traore.id,
        conceptCode: 'diagnostic-general',
        code: 'HTA-ESSENTIELLE',
        onsetDate: deps.date(-600),
        isPrimary: true,
      },
      ctx,
    )
    out.conditions++
    if (
      await ensureExternalTreatment(db, repos, ctx, {
        patientId: traore.id,
        source: 'other-prescriber',
        code: 'AMLODIPINE-5',
        label: 'Amlodipine 5 mg',
        dci: 'Amlodipine',
        dosage: '1 comprimé le matin',
        sourceDetail: 'Traitement initié au CSCom voisin',
      })
    ) {
      out.medicationStatements++
    }
  }

  // Konaté — asthma inhaler from another facility (checks reconcile against local Rx).
  if (konate) {
    if (
      await ensureExternalTreatment(db, repos, ctx, {
        patientId: konate.id,
        source: 'other-prescriber',
        code: 'SALBUTAMOL-INH',
        label: 'Salbutamol inhalateur',
        dci: 'Salbutamol',
        dosage: '2 bouffées si crise',
        sourceDetail: 'Inhalateur de secours — autre établissement',
      })
    ) {
      out.medicationStatements++
    }
  }

  // Sangaré — rural chart: one traditional remedy so the reconciliation UI is not empty of that source.
  if (sangare) {
    if (
      await ensureExternalTreatment(db, repos, ctx, {
        patientId: sangare.id,
        source: 'traditional',
        label: 'Décoction de feuilles (remède traditionnel)',
        dosage: 'Une tasse le soir',
        sourceDetail: 'Rapporté par le patient — non catalogue',
      })
    ) {
      out.medicationStatements++
    }
  }

  deps.counters.conditions += out.conditions
  deps.counters.observations += out.observations
  deps.counters.prescriptions += out.prescriptions
  return out
}
