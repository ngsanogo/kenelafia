/**
 * This suite writes sealed, under a session DEK: prescription `lines`, movement `prescriptionId` /
 * `delta`, and invoice `sourceMovementIds` must be hydrated through the repository (`listActive` /
 * `get`) rather than read raw off Dexie, or dispensing could go unrecognised as already billed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import {
  cancelPrescription,
  prescribe,
  PrescriptionSealBrokenError,
  revisePrescription,
} from './prescriptions'
import { createStockItem, dispenseStock, listStockItems, receiveStock } from './pharmacy'
import { addDays } from '@/clinical/obstetric'
import { todayLocalIso } from '@/core/clock'
import { createInvoice, seedDefaultTariffs, voidInvoice } from './billing'
import { buildCashQueue } from './cashQueue'
import { mergePatients } from './patients'
import {
  dispensePrescriptionLine,
  listPrescriptionsPendingDispense,
  billDispenseMovements,
  listUnbilledDispenseMovements,
  InsufficientStockError,
  OverDispenseError,
  PrescriptionNotDispensableError,
  PrescriptionSupersededError,
  LineFullyDispensedError,
} from './prescriptionDispensing'

let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let counter = 0
let patientId: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

const LINES = [
  {
    code: 'PARA-500',
    label: 'Paracétamol 500 mg',
    dci: 'Paracétamol',
    dosage: '1 comprimé x3/j',
    quantity: 21,
  },
  { code: 'AMOX-500', label: 'Amoxicilline 500 mg', dosage: '1 gélule matin et soir', quantity: 20 },
]

async function seedSite() {
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Pharmacie',
    codePrefix: 'PHA',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  } satisfies SiteSingleton)
}

beforeEach(async () => {
  db = openDb(`test-rx-dispense-${counter++}`)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite()
  patientId = (
    await repos.patients.create(
      {
        family: 'Diallo',
        given: ['Moussa'],
        gender: 'male',
        birthDate: '1988-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
  ).id
})
afterEach(async () => {
  await db.delete()
})

describe('dispensePrescriptionLine', () => {
  it('decrements stock, links movement to prescription, completes rx when all lines done', async () => {
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const rx = await prescribe(db, repos, { patientId, lines: LINES }, ctx)

    const { prescription, movements, item } = await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 21 },
      ctx,
    )
    expect(item.quantityOnHand).toBe(79)
    expect(movements).toHaveLength(1) // single unspecified lot → one movement
    expect(movements[0].prescriptionId).toBe(rx.id)
    expect(prescription.lines[0].dispensedQuantity).toBe(21)

    const { prescription: done } = await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: rx.id, lineIndex: 1, stockItemId: stock.id, quantity: 20 },
      ctx,
    )
    expect(done.status).toBe('completed')
  })

  it('splits a prescription dispense across FEFO lots (one movement per lot)', async () => {
    const today = todayLocalIso()
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 0 },
      ctx,
    )
    await receiveStock(db, repos, stock.id, 100, ctx, {
      batchNumber: 'LATE',
      expiryDate: addDays(today, 730),
    })
    await receiveStock(db, repos, stock.id, 6, ctx, {
      batchNumber: 'SOON',
      expiryDate: addDays(today, 30),
    })
    const rx = await prescribe(db, repos, { patientId, lines: [LINES[0]] }, ctx)

    const { movements } = await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 10 },
      ctx,
    )

    expect(movements).toHaveLength(2)
    expect(movements.map((m) => [m.batchNumber, m.delta])).toEqual([
      ['SOON', -6],
      ['LATE', -4],
    ])
    expect(movements.every((m) => m.prescriptionId === rx.id && m.prescriptionLineIndex === 0)).toBe(
      true,
    )
  })

  it('refuses over-dispensing', async () => {
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const rx = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    await expect(
      dispensePrescriptionLine(
        db,
        repos,
        { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 22 },
        ctx,
      ),
    ).rejects.toBeInstanceOf(OverDispenseError)
  })

  it('refuses insufficient stock without side effects', async () => {
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 5 },
      ctx,
    )
    const rx = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    await expect(
      dispensePrescriptionLine(
        db,
        repos,
        { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 10 },
        ctx,
      ),
    ).rejects.toBeInstanceOf(InsufficientStockError)
    // Read through the pharmacy repo: on-hand is derived from the journal, and the stored
    // counter is not maintained.
    expect((await listStockItems(db, repos)).find((x) => x.id === stock.id)?.quantityOnHand).toBe(5)
  })

  it('refuses a fully dispensed line while rx stays active', async () => {
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const rx = await prescribe(
      db,
      repos,
      { patientId, lines: [LINES[0], { label: 'Vitamine C', dosage: '1/j', quantity: 10 }] },
      ctx,
    )
    await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 21 },
      ctx,
    )
    await expect(
      dispensePrescriptionLine(
        db,
        repos,
        { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 1 },
        ctx,
      ),
    ).rejects.toBeInstanceOf(LineFullyDispensedError)
  })

  it('refuses dispensing a completed prescription', async () => {
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const rx = await prescribe(db, repos, { patientId, lines: [LINES[0]] }, ctx)
    await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 21 },
      ctx,
    )
    await expect(
      dispensePrescriptionLine(
        db,
        repos,
        { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 1 },
        ctx,
      ),
    ).rejects.toBeInstanceOf(PrescriptionNotDispensableError)
  })

  it('refuses to dispense a prescription whose lines no longer match its seal', async () => {
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const rx = await prescribe(db, repos, { patientId, lines: [LINES[0]] }, ctx)
    // An edit that bypasses issue/revise: the quantity a pharmacist would hand over changes.
    await repos.prescriptions.update(rx.id, { lines: [{ ...rx.lines[0], quantity: 90 }] }, ctx)

    await expect(
      dispensePrescriptionLine(
        db,
        repos,
        { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 90 },
        ctx,
      ),
    ).rejects.toBeInstanceOf(PrescriptionSealBrokenError)
    // Nothing left the shelf.
    expect((await listStockItems(db, repos))[0].quantityOnHand).toBe(100)
  })

  it('refuses to dispense a prescription a revision replaced, and dispenses the revision', async () => {
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const original = await prescribe(db, repos, { patientId, lines: [LINES[0]] }, ctx)
    const revision = await revisePrescription(
      db,
      repos,
      original.id,
      { patientId, lines: [{ ...LINES[0], quantity: 9 }] },
      ctx,
    )

    await expect(
      dispensePrescriptionLine(
        db,
        repos,
        { prescriptionId: original.id, lineIndex: 0, stockItemId: stock.id, quantity: 21 },
        ctx,
      ),
    ).rejects.toBeInstanceOf(PrescriptionSupersededError)
    expect((await listStockItems(db, repos))[0].quantityOnHand).toBe(100)

    const { item } = await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: revision.id, lineIndex: 0, stockItemId: stock.id, quantity: 9 },
      ctx,
    )
    expect(item.quantityOnHand).toBe(91)
  })

  it('keeps refusing the original once its revision is cancelled', async () => {
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const original = await prescribe(db, repos, { patientId, lines: [LINES[0]] }, ctx)
    const revision = await revisePrescription(
      db,
      repos,
      original.id,
      { patientId, lines: [LINES[0]] },
      ctx,
    )
    await cancelPrescription(db, repos, revision.id, ctx, 'stopped')

    await expect(
      dispensePrescriptionLine(
        db,
        repos,
        { prescriptionId: original.id, lineIndex: 0, stockItemId: stock.id, quantity: 1 },
        ctx,
      ),
    ).rejects.toBeInstanceOf(PrescriptionSupersededError)
  })
})

describe('billing on dispense', () => {
  it('batches multiple dispenses into one invoice via the cash desk', async () => {
    await seedDefaultTariffs(db, repos, ctx)
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const rx = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    const a = await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 10 },
      ctx,
    )
    const b = await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: rx.id, lineIndex: 1, stockItemId: stock.id, quantity: 5 },
      ctx,
    )
    expect(await listUnbilledDispenseMovements(db, repos)).toHaveLength(2)
    const movementIds = [...a.movements, ...b.movements].map((m) => m.id)
    const invoice = await billDispenseMovements(db, repos, { patientId, movementIds }, ctx)
    expect(invoice.lines).toHaveLength(2)
    expect(invoice.sourceMovementIds).toEqual(movementIds)
    expect(await listUnbilledDispenseMovements(db, repos)).toHaveLength(0)
  })

  it('still bills what was handed over before the prescription was cancelled', async () => {
    await seedDefaultTariffs(db, repos, ctx)
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const rx = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    const { movements } = await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 10 },
      ctx,
    )
    await cancelPrescription(db, repos, rx.id, ctx, 'stopped')

    const [row] = await buildCashQueue(db, repos, { dispensing: true })
    expect(row.unbilledLines).toMatchObject([
      { movementId: movements[0].id, quantity: 10, prescriptionCancelled: true },
    ])
    const movementIds = row.unbilledLines.map((line) => line.movementId)
    const invoice = await billDispenseMovements(db, repos, { patientId, movementIds }, ctx)
    expect(invoice.lines).toMatchObject([{ quantity: 10 }])
    expect(await buildCashQueue(db, repos, { dispensing: true })).toMatchObject([{ unbilledLines: [] }])
  })
})

/**
 * The cash queue filters on cleartext before it decrypts anything. The oracle is the one used for
 * the shelf: envelopes rotated between rows so that opening any of them fails AES-GCM. A listing
 * that decrypted a billed movement, a stock receipt or another patient's invoice would throw; one
 * that filters first returns the right queue.
 */
describe('cash queue reads (#66)', () => {
  async function setUpQueue() {
    await seedDefaultTariffs(db, repos, ctx)
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const rx = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    const dispense = async (lineIndex: number, quantity: number) =>
      (
        await dispensePrescriptionLine(
          db,
          repos,
          { prescriptionId: rx.id, lineIndex, stockItemId: stock.id, quantity },
          ctx,
        )
      ).movements
    const billedA = await dispense(0, 3)
    const billedB = await dispense(0, 2)
    const unbilled = await dispense(1, 4)
    const invoice = await billDispenseMovements(
      db,
      repos,
      { patientId, movementIds: [...billedA, ...billedB].map((m) => m.id) },
      ctx,
    )
    // Another patient, with a consultation invoice and no dispensation at all.
    const other = await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Fanta'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const otherInvoice = await createInvoice(
      db,
      repos,
      {
        patientId: other.id,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
      },
      ctx,
    )
    return { stock, billed: [...billedA, ...billedB], unbilled, invoice, otherInvoice }
  }

  it('opens no billed movement, no stock receipt and no other patient invoice', async () => {
    const { stock, billed, unbilled, invoice, otherInvoice } = await setUpQueue()

    // Make every envelope the queue has no business opening unreadable (AAD binds each to its id).
    const billedRows = await db.stockMovements.bulkGet(billed.map((m) => m.id))
    const receipt = (
      await db.stockMovements.where('[del+stockItemId]').equals([0, stock.id]).toArray()
    ).find((m) => m.type === 'in')!
    const swap = [...billedRows.map((r) => r!), receipt]
    for (let i = 0; i < swap.length; i++) {
      await db.stockMovements.update(swap[i].id, { enc: swap[(i + 1) % swap.length].enc })
    }
    const invoiceRow = (await db.invoices.get(invoice.id))!
    await db.invoices.update(otherInvoice.id, { enc: invoiceRow.enc })
    await expect(repos.invoices.get(otherInvoice.id)).rejects.toHaveProperty('name', 'OperationError')
    await expect(repos.stockMovements.get(receipt.id)).rejects.toHaveProperty('name', 'OperationError')

    const queue = await listUnbilledDispenseMovements(db, repos)
    expect(queue.map((r) => r.movement.id)).toEqual(unbilled.map((m) => m.id))
    expect(queue[0]).toMatchObject({ quantity: 4, line: { code: 'AMOX-500' } })
  })

  it('reads an unchanged invoice once per envelope, and again once it is re-sealed', async () => {
    const { billed, unbilled, invoice } = await setUpQueue()
    expect(await listUnbilledDispenseMovements(db, repos)).toHaveLength(unbilled.length)

    const invoiceHydrate = vi.spyOn(repos.invoices, 'hydrateRows')
    expect(await listUnbilledDispenseMovements(db, repos)).toHaveLength(unbilled.length)
    // Still called — that is the read guard — but with nothing left to decrypt.
    expect(invoiceHydrate.mock.calls.map(([rows]) => rows.length)).toEqual([0])

    // An edit re-seals the invoice under a fresh IV: it is read again, exactly once.
    await repos.invoices.update(invoice.id, { notes: 'Payé en deux fois' }, ctx)
    invoiceHydrate.mockClear()
    expect(await listUnbilledDispenseMovements(db, repos)).toHaveLength(unbilled.length)
    expect(invoiceHydrate.mock.calls.map(([rows]) => rows.map((r) => r.id))).toEqual([[invoice.id]])

    // Voided (a clear status): its movements are unbilled again, without opening the invoice.
    await voidInvoice(db, repos, invoice.id, 'Erreur de saisie', ctx)
    const queue = await listUnbilledDispenseMovements(db, repos)
    expect(queue.map((r) => r.movement.id).sort()).toEqual(
      [...billed, ...unbilled].map((m) => m.id).sort(),
    )
  })

  it('batch billing reads only the billed patient invoices', async () => {
    const { unbilled, otherInvoice } = await setUpQueue()
    const invoiceRow = (await db.invoices.get(otherInvoice.id))!
    // The other patient's invoice becomes unreadable: billing this patient must not care.
    const mine = (await db.invoices.where('[del+patientId]').equals([0, patientId]).first())!
    await db.invoices.update(invoiceRow.id, { enc: mine.enc })

    const issued = await billDispenseMovements(
      db,
      repos,
      { patientId, movementIds: unbilled.map((m) => m.id) },
      ctx,
    )
    expect(issued.sourceMovementIds).toEqual(unbilled.map((m) => m.id))
    expect(await listUnbilledDispenseMovements(db, repos)).toEqual([])
  })
})

/**
 * Pins that `billedMovementIds` can read invoices by patient id without widening over merge aliases
 * only because a movement and the invoice that bills it carry the same patient id after a merge.
 * Losing that agreement would let the cash desk re-offer an already-paid dispensation.
 */
describe('cash queue across a record merge', () => {
  it('never offers a billed dispensation again once its record is merged away', async () => {
    await seedDefaultTariffs(db, repos, ctx)
    const stock = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
    const duplicate = await repos.patients.create(
      {
        family: 'Diallo',
        given: ['Moussa', 'Doublon'],
        gender: 'male',
        birthDate: '1988-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const rx = await prescribe(db, repos, { patientId: duplicate.id, lines: LINES }, ctx)
    const dispense = async (lineIndex: number, quantity: number) =>
      (
        await dispensePrescriptionLine(
          db,
          repos,
          { prescriptionId: rx.id, lineIndex, stockItemId: stock.id, quantity },
          ctx,
        )
      ).movements
    const billed = await dispense(0, 3)
    const unbilled = await dispense(1, 4)
    await billDispenseMovements(
      db,
      repos,
      { patientId: duplicate.id, movementIds: billed.map((m) => m.id) },
      ctx,
    )

    await mergePatients(db, repos, patientId, duplicate.id, ctx) // survivor = patientId

    const queue = await listUnbilledDispenseMovements(db, repos)
    expect(queue.map((r) => r.movement.id)).toEqual(unbilled.map((m) => m.id))

    // The write path holds the other half: the cash desk bills under the id it read on the row,
    // and billing a merged-away record's movement under the survivor's id is refused.
    await expect(
      billDispenseMovements(db, repos, { patientId, movementIds: unbilled.map((m) => m.id) }, ctx),
    ).rejects.toHaveProperty('name', 'DispenseBillingPatientMismatchError')
    const issued = await billDispenseMovements(
      db,
      repos,
      { patientId: queue[0].movement.patientId!, movementIds: unbilled.map((m) => m.id) },
      ctx,
    )
    expect(issued.patientId).toBe(duplicate.id)
    expect(await listUnbilledDispenseMovements(db, repos)).toEqual([])
  })
})

describe('listPrescriptionsPendingDispense', () => {
  it('lists active prescriptions with remaining lines only', async () => {
    const a = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    const b = await prescribe(
      db,
      repos,
      {
        patientId,
        lines: [{ label: 'Fer', dosage: '1/j', quantity: 30 }],
        prescribedAt: '2026-01-01T08:00:00.000Z',
      },
      ctx,
    )
    expect((await listPrescriptionsPendingDispense(db, repos)).map((x) => x.id)).toEqual([a.id, b.id])
  })

  it('lists the revision and not the prescription it replaced', async () => {
    const original = await prescribe(
      db,
      repos,
      { patientId, lines: LINES, prescribedAt: '2026-01-01T08:00:00.000Z' },
      ctx,
    )
    const revision = await revisePrescription(
      db,
      repos,
      original.id,
      { patientId, lines: [LINES[0]] },
      ctx,
    )
    expect((await listPrescriptionsPendingDispense(db, repos)).map((x) => x.id)).toEqual([revision.id])
  })
})

/**
 * The stock movements are the record of what left the shelf; a line's `dispensedQuantity` is a
 * counter written after them, in its own transaction. It falls behind them after a cut between
 * the two writes, and when two pharmacists dispense the same line offline (the server keeps the
 * larger of their two counters, not their sum).
 */
describe('what the movement journal says was dispensed', () => {
  async function paracetamolOnTheShelf() {
    return createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100 },
      ctx,
    )
  }
  const onHand = async (id: string) =>
    (await listStockItems(db, repos)).find((i) => i.id === id)?.quantityOnHand

  it('refuses to dispense again what left the shelf before a cut stopped the count', async () => {
    const stock = await paracetamolOnTheShelf()
    const rx = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    const line = { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 21 }
    const cut = vi.spyOn(repos.prescriptions, 'update').mockRejectedValueOnce(new Error('power cut'))
    await expect(dispensePrescriptionLine(db, repos, line, ctx)).rejects.toThrow('power cut')
    cut.mockRestore()

    await expect(dispensePrescriptionLine(db, repos, line, ctx)).rejects.toBeInstanceOf(
      LineFullyDispensedError,
    )
    expect(await onHand(stock.id)).toBe(79)
    const [queued] = await listPrescriptionsPendingDispense(db, repos)
    expect(queued?.lines.map((l) => l.dispensedQuantity)).toEqual([21, undefined])
  })

  it('lets someone who may not prescribe dispense, on the movements alone', async () => {
    const stock = await paracetamolOnTheShelf()
    const rx = await prescribe(db, repos, { patientId, lines: [LINES[0]] }, ctx)
    const pharmacist: WriteContext = {
      ...ctx,
      permissionOverrides: { grant: [], revoke: ['prescription:write'] },
    }
    const dispense = (quantity: number) =>
      dispensePrescriptionLine(
        db,
        repos,
        { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity },
        pharmacist,
      )

    const first = await dispense(15)
    expect(first.prescription.lines[0].dispensedQuantity).toBe(15)
    expect(await onHand(stock.id)).toBe(85)
    // Nothing the server would refuse: the prescription is as the prescriber left it.
    expect((await repos.prescriptions.get(rx.id))?.lines[0].dispensedQuantity).toBeUndefined()

    // The queue and the limit hold all the same.
    expect((await listPrescriptionsPendingDispense(db, repos))[0].lines[0].dispensedQuantity).toBe(15)
    await expect(dispense(7)).rejects.toBeInstanceOf(OverDispenseError)
    await dispense(6)
    expect(await onHand(stock.id)).toBe(79)
    expect(await listPrescriptionsPendingDispense(db, repos)).toEqual([])
    await expect(dispense(1)).rejects.toBeInstanceOf(LineFullyDispensedError)
  })

  it('counts what another workstation dispensed on the same line', async () => {
    const stock = await paracetamolOnTheShelf()
    const rx = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    // The other workstation's movement has arrived; its count lost to this one's on the server.
    await dispenseStock(db, repos, stock.id, 15, ctx, {
      patientId,
      prescriptionId: rx.id,
      prescriptionLineIndex: 0,
    })

    const [queued] = await listPrescriptionsPendingDispense(db, repos)
    expect(queued?.lines[0].dispensedQuantity).toBe(15)
    await expect(
      dispensePrescriptionLine(
        db,
        repos,
        { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 21 },
        ctx,
      ),
    ).rejects.toBeInstanceOf(OverDispenseError)
    const { prescription } = await dispensePrescriptionLine(
      db,
      repos,
      { prescriptionId: rx.id, lineIndex: 0, stockItemId: stock.id, quantity: 6 },
      ctx,
    )
    expect(prescription.lines[0].dispensedQuantity).toBe(21)
  })

  it('drops from the queue a prescription the journal shows fully dispensed', async () => {
    const stock = await paracetamolOnTheShelf()
    const rx = await prescribe(db, repos, { patientId, lines: [LINES[0]] }, ctx)
    await dispenseStock(db, repos, stock.id, 21, ctx, {
      patientId,
      prescriptionId: rx.id,
      prescriptionLineIndex: 0,
    })
    expect(await listPrescriptionsPendingDispense(db, repos)).toEqual([])
  })
})
