import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from '@/repo/repositories'
import type { Encounter, Patient, StockItem } from '@kenelafia/domain/entities'
import type { WriteContext } from '@/repo/repository'
import { prescribe } from '@/repo/prescriptions'
import { createStockItem } from '@/repo/pharmacy'
import { dispensePrescriptionLine } from '@/repo/prescriptionDispensing'
import type { DemoSeedHelpers } from './demoLifeStorySeed.types'
import { demoMay } from './demoPermission'

/** Demo stock IDs — seeded once per demo load. */
export interface DemoPharmacyStock {
  paracetamolId: string
  amoxicillinId: string
  artemetherId: string
  amlodipineId: string
}

export interface DemoClinicalCounters {
  prescriptions: number
  stockItems: number
  dispenses: number
}

const RX_PALU = [
  {
    code: 'ACT-AM',
    label: 'Artéméther-Luméfantrine',
    dci: 'Artéméther-Luméfantrine',
    dosage: '4 comprimés matin et soir × 3 jours',
    quantity: 24,
    durationDays: 3,
  },
  {
    code: 'PARA-500',
    label: 'Paracétamol 500 mg',
    dci: 'Paracétamol',
    dosage: '1 comprimé si fièvre',
    quantity: 10,
    durationDays: 3,
  },
] as const

const RX_HTA = [
  {
    code: 'AMLO-5',
    label: 'Amlodipine 5 mg',
    dci: 'Amlodipine',
    dosage: '1 comprimé le matin',
    quantity: 30,
  },
] as const

/** Idempotent pharmacy shelf for demo dispensing (synthetic stock only). */
export async function seedDemoPharmacyStock(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  d: DemoClinicalCounters,
): Promise<DemoPharmacyStock | null> {
  // A facility without the pharmacy keeps no stock: the prescriptions are written, never dispensed.
  if (!demoMay(ctx, 'pharmacy:write')) return null
  const existing = await db.stockItems.where('del').equals(0).toArray()
  const find = (label: string) => existing.find((s) => s.label === label)

  async function ensure(
    label: string,
    unit: string,
    qty: number,
    lot: { batchNumber: string; expiryDate: string },
  ): Promise<StockItem> {
    const hit = find(label)
    if (hit) return hit
    d.stockItems++
    // A named lot + expiry so the demo shelf shows per-lot tracking and lot recall. Far-future
    // expiries keep the demo's own dispensing unblocked.
    return createStockItem(
      db,
      repos,
      { label, unit, quantityOnHand: qty, batchNumber: lot.batchNumber, expiryDate: lot.expiryDate },
      ctx,
    )
  }

  const [para, amox, act, amlo] = await Promise.all([
    ensure('Paracétamol 500 mg', 'tablet', 20_000, {
      batchNumber: 'PARA-2026A',
      expiryDate: '2027-09-30',
    }),
    ensure('Amoxicilline 500 mg', 'capsule', 15_000, {
      batchNumber: 'AMOX-2026B',
      expiryDate: '2027-06-30',
    }),
    ensure('Artéméther-Luméfantrine', 'tablet', 15_000, {
      batchNumber: 'ACT-2026C',
      expiryDate: '2027-11-30',
    }),
    ensure('Amlodipine 5 mg', 'tablet', 10_000, {
      batchNumber: 'AMLO-2026D',
      expiryDate: '2028-01-31',
    }),
  ])
  return { paracetamolId: para.id, amoxicillinId: amox.id, artemetherId: act.id, amlodipineId: amlo.id }
}

/** Prescribe + optional partial/full dispense. */
export async function seedPrescriptionCycle(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  patient: Patient,
  enc: Encounter,
  kind: 'palu' | 'hta',
  stock: DemoPharmacyStock | null,
  prescribedAt: string,
  d: DemoClinicalCounters,
  opts: { fullDispense?: boolean } = {},
): Promise<void> {
  const lines = kind === 'palu' ? [...RX_PALU] : [...RX_HTA]
  const rx = await prescribe(
    db,
    repos,
    {
      patientId: patient.id,
      encounterId: enc.id,
      prescribedAt,
      lines: lines.map((l) => ({ ...l })),
    },
    ctx,
  )
  d.prescriptions++
  if (!stock) return

  const full = opts.fullDispense !== false
  if (kind === 'palu') {
    const q0 = full ? 24 : 12
    await dispensePrescriptionLine(
      db,
      repos,
      {
        prescriptionId: rx.id,
        lineIndex: 0,
        stockItemId: stock.artemetherId,
        quantity: q0,
      },
      ctx,
    )
    d.dispenses++
    if (full) {
      await dispensePrescriptionLine(
        db,
        repos,
        {
          prescriptionId: rx.id,
          lineIndex: 1,
          stockItemId: stock.paracetamolId,
          quantity: 10,
        },
        ctx,
      )
      d.dispenses++
    }
  } else {
    await dispensePrescriptionLine(
      db,
      repos,
      {
        prescriptionId: rx.id,
        lineIndex: 0,
        stockItemId: stock.amlodipineId,
        quantity: full ? 30 : 15,
      },
      ctx,
    )
    d.dispenses++
  }
}

/** VITALS-only screening visits (programme constantes). */
export async function seedVitalsScreening(
  patient: Patient,
  h: DemoSeedHelpers,
  count: number,
  lastDelta: number,
  spanDays: number,
): Promise<Encounter[]> {
  const { spacedVisitDeltas } = await import('./demoLongitudinal')
  const deltas = spacedVisitDeltas(count, lastDelta, spanDays)
  const out: Encounter[] = []
  for (let i = 0; i < deltas.length; i++) {
    const enc = await h.visit(patient, 'VITALS', 'Prise de constantes', deltas[i], { finish: true })
    await h.vitals(enc, h.at(deltas[i]), {
      poids: 62 + i * 0.4,
      'ta-systolique': 118 + (i % 3) * 4,
      'ta-diastolique': 74 + (i % 2) * 2,
      temperature: 36.8,
      pouls: 76 + i,
    })
    out.push(enc)
  }
  return out
}
