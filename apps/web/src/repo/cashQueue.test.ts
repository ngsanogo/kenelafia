/**
 * Pins that the queue is built SEALED (a session DEK), not via `makeRepositories(db)` with no key:
 * reading invoices raw would leave `sourceMovementIds` `undefined`, so an already-billed dispense
 * would come back to the cash desk as unbilled — a second charge, not a display glitch.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { seedDefaultTariffs, createInvoice, recordPayment } from './billing'
import { prescribe } from './prescriptions'
import { createStockItem } from './pharmacy'
import { dispensePrescriptionLine } from './prescriptionDispensing'
import {
  buildCashQueue,
  cashQueueCounts,
  cashQueueBadgeCount,
  patientBillingTabBadgeCount,
  patientCashQueueSummary,
  listPatientOutstandingBalances,
  facilityOutstandingTotalXof,
} from './cashQueue'
import { mergePatients } from './patients'

let counter = 0
let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let patientA: string
let patientB: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

beforeEach(async () => {
  db = openDb(`test-cash-queue-${counter++}`)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  } satisfies SiteSingleton)

  patientA = (
    await repos.patients.create(
      {
        family: 'Diallo',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
  ).id
  patientB = (
    await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Moussa'],
        gender: 'male',
        birthDate: '1985-06-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
  ).id

  await seedDefaultTariffs(db, repos, ctx)
})
afterEach(async () => {
  await db.delete()
})

describe('buildCashQueue', () => {
  it('aggregates unbilled dispenses and outstanding invoices per patient', async () => {
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const rx = await prescribe(
      db,
      repos,
      {
        patientId: patientA,
        lines: [{ code: 'PARA-500', label: 'Paracétamol 500 mg', dosage: '1 cp x3/j', quantity: 10 }],
      },
      ctx,
    )
    await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 5 },
      ctx,
    )

    const unpaid = await createInvoice(
      db,
      repos,
      {
        patientId: patientB,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 5000, quantity: 1 }],
      },
      ctx,
    )
    await recordPayment(db, repos, { invoiceId: unpaid.id, method: 'cash', amountXof: 2000 }, ctx)

    const queue = await buildCashQueue(db, repos, { dispensing: true })
    expect(queue).toHaveLength(2)

    const rowA = queue.find((r) => r.patientId === patientA)!
    expect(rowA.unbilledLines).toHaveLength(1)
    expect(rowA.outstanding).toHaveLength(0)

    const rowB = queue.find((r) => r.patientId === patientB)!
    expect(rowB.unbilledLines).toHaveLength(0)
    expect(rowB.outstanding).toHaveLength(1)
    expect(rowB.outstanding[0].balanceXof).toBe(3000)

    // A desk without pharmacy rights sees the unpaid invoice, never the dispensing it may not read.
    const desk = await buildCashQueue(db, repos, { dispensing: false })
    expect(desk.map((r) => [r.patientId, r.unbilledLines.length, r.outstanding.length])).toEqual([
      [patientB, 0, 1],
    ])
  })

  it('returns empty when nothing is pending', async () => {
    expect(await buildCashQueue(db, repos, { dispensing: true })).toEqual([])
    const counts = { patients: 0, unbilledLines: 0, unpaidInvoices: 0 }
    expect(await cashQueueCounts(db, repos, { dispensing: true })).toEqual(counts)
    expect(cashQueueBadgeCount(counts)).toBe(0)
  })

  it('cashQueueBadgeCount mirrors patient count', async () => {
    const unpaid = await createInvoice(
      db,
      repos,
      {
        patientId: patientA,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
      },
      ctx,
    )
    expect(unpaid.id).toBeTruthy()
    const counts = await cashQueueCounts(db, repos, { dispensing: false })
    expect(cashQueueBadgeCount(counts)).toBe(1)
  })
})

describe('patientCashQueueSummary', () => {
  it('counts unpaid invoices and unbilled lines for one patient only', async () => {
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const rx = await prescribe(
      db,
      repos,
      {
        patientId: patientA,
        lines: [{ code: 'PARA-500', label: 'Paracétamol 500 mg', dosage: '1 cp x3/j', quantity: 10 }],
      },
      ctx,
    )
    await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 5 },
      ctx,
    )
    await createInvoice(
      db,
      repos,
      {
        patientId: patientA,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 3000, quantity: 1 }],
      },
      ctx,
    )
    await createInvoice(
      db,
      repos,
      {
        patientId: patientB,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
      },
      ctx,
    )

    const summaryA = await patientCashQueueSummary(db, repos, patientA, { dispensing: true })
    expect(summaryA).toEqual({ unpaidInvoices: 1, unbilledLines: 1, balanceDueXof: 3000 })
    expect(patientBillingTabBadgeCount(summaryA)).toBe(1)

    const summaryB = await patientCashQueueSummary(db, repos, patientB, { dispensing: true })
    expect(summaryB).toEqual({ unpaidInvoices: 1, unbilledLines: 0, balanceDueXof: 2000 })
    expect(patientBillingTabBadgeCount(summaryB)).toBe(1)
  })

  it('counts what is owed on a record merged into this one', async () => {
    await createInvoice(
      db,
      repos,
      {
        patientId: patientB,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
      },
      ctx,
    )
    await mergePatients(db, repos, patientA, patientB, ctx)

    expect(await patientCashQueueSummary(db, repos, patientA, { dispensing: true })).toEqual({
      unpaidInvoices: 1,
      unbilledLines: 0,
      balanceDueXof: 2000,
    })
  })

  it('patientBillingTabBadgeCount shows unbilled lines when no unpaid invoice', async () => {
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const rx = await prescribe(
      db,
      repos,
      {
        patientId: patientA,
        lines: [{ code: 'PARA-500', label: 'Paracétamol 500 mg', dosage: '1 cp x3/j', quantity: 10 }],
      },
      ctx,
    )
    await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 2 },
      ctx,
    )
    await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 3 },
      ctx,
    )

    const summary = await patientCashQueueSummary(db, repos, patientA, { dispensing: true })
    expect(summary.unpaidInvoices).toBe(0)
    expect(summary.unbilledLines).toBe(2)
    expect(patientBillingTabBadgeCount(summary)).toBe(2)
  })
})

describe('listPatientOutstandingBalances (CAI-08)', () => {
  it('rolls open balances by patient and ignores unbilled dispenses', async () => {
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const rx = await prescribe(
      db,
      repos,
      {
        patientId: patientA,
        lines: [{ code: 'PARA-500', label: 'Paracétamol 500 mg', dosage: '1 cp x3/j', quantity: 10 }],
      },
      ctx,
    )
    await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 5 },
      ctx,
    )

    await createInvoice(
      db,
      repos,
      {
        patientId: patientA,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
      },
      ctx,
    )
    const partial = await createInvoice(
      db,
      repos,
      {
        patientId: patientB,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 5000, quantity: 1 }],
      },
      ctx,
    )
    await recordPayment(db, repos, { invoiceId: partial.id, method: 'cash', amountXof: 1000 }, ctx)
    // Settled invoice must not appear.
    const paid = await createInvoice(
      db,
      repos,
      {
        patientId: patientB,
        lines: [{ label: 'Acte', category: 'procedure', unitPriceXof: 500, quantity: 1 }],
      },
      ctx,
    )
    await recordPayment(db, repos, { invoiceId: paid.id, method: 'cash', amountXof: 500 }, ctx)

    const rows = await listPatientOutstandingBalances(db, repos)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ patientId: patientB, balanceXof: 4000, invoiceCount: 1 })
    expect(rows[1]).toMatchObject({ patientId: patientA, balanceXof: 2000, invoiceCount: 1 })
    // patientA's unbilled dispense is cash-queue work, not a reste à payer.
    expect(facilityOutstandingTotalXof(rows)).toBe(6000)
  })
})
