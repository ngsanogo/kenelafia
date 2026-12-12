/**
 * This suite writes sealed, under a session DEK — not `makeRepositories(db)` with no key, which
 * would leave every sealed field reading back off the raw row and the suite green no matter what.
 *
 * `listTariffs` filters on `t.active`, which is sealed: read off a raw row it is `undefined`,
 * hence falsy, dropping every tariff into an empty schedule — and as the SSOT of the grid, taking
 * the invoice editor, consultation billing and dispensing down with it. Filter before you hydrate,
 * or you filter ciphertext.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, stationSeries, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import type { InvoiceLine, PatientCoverage } from '@kenelafia/domain/entities'
import { ForbiddenError } from '@kenelafia/api-contract'
import { BillingError } from '@kenelafia/domain/errors'
import { invoiceBalanceXof, settledXof } from '@kenelafia/domain/billing'
import {
  createInvoice,
  createTariff,
  deactivateTariff,
  getInvoiceWithPayments,
  listInvoicePayments,
  listPatientInvoices,
  listRecentInvoices,
  listTariffs,
  recordPayment,
  recordFullCashPayment,
  recordFullBalancePayment,
  reversePayment,
  seedDefaultTariffs,
  updateTariff,
  voidInvoice,
  prepareCashClosing,
  closeCashDay,
  isWorkstationCashDayClosed,
  loadCoverageBordereauxSources,
} from './billing'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let dbName: string
let patientId: string
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}
/** A role without cash-desk rights (not yet a real one) — proves the RBAC guard blocks. */
const noBillingCtx: WriteContext = { ...ctx, role: 'lecteur' as unknown as WriteContext['role'] }

const line = (overrides: Partial<InvoiceLine> = {}): InvoiceLine => ({
  label: 'Consultation',
  category: 'consultation',
  unitPriceXof: 2000,
  quantity: 1,
  ...overrides,
})

async function seed() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  const p = await repos.patients.create(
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
  patientId = p.id
}

beforeEach(async () => {
  dbName = `test-billing-${dbCounter++}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seed()
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('recent invoices (site list)', () => {
  // `listRecentInvoices` pages from the `[del+issuedAt]` index: if `issuedAt` were not a cleartext
  // key on Invoice, it would live only inside `enc`, the index column would always be undefined,
  // and the query would return nothing — even while the cash queue (indexed on the cleartext
  // `status`) still showed invoices. Filtering/paging happens on the cleartext column, so the
  // field it reads must stay clear.
  it('returns issued invoices (proves issuedAt is indexed, not sealed away)', async () => {
    const a = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    const b = await createInvoice(db, repos, { patientId, lines: [line({ label: 'Pansement' })] }, ctx)

    const recent = await listRecentInvoices(db, repos)
    const ids = recent.map((i) => i.readableId)
    expect(ids).toContain(a.readableId)
    expect(ids).toContain(b.readableId)
    expect(recent).toHaveLength(2)
  })

  it('honours the limit argument', async () => {
    await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    expect(await listRecentInvoices(db, repos, 2)).toHaveLength(2)
  })
})

describe('tariff schedule', () => {
  it('creates a tariff and lists it (active by default)', async () => {
    const t = await createTariff(
      db,
      repos,
      { code: 'CONSULT', label: 'Consultation', category: 'consultation', priceXof: 2000 },
      ctx,
    )
    expect(t.active).toBe(true)
    const list = await listTariffs(db, repos)
    expect(list.map((x) => x.code)).toContain('CONSULT')
  })

  it('rejects a non-integer / negative price', async () => {
    await expect(
      createTariff(db, repos, { code: 'X', label: 'X', category: 'other', priceXof: -5 }, ctx),
    ).rejects.toBeInstanceOf(BillingError)
    await expect(
      createTariff(db, repos, { code: 'Y', label: 'Y', category: 'other', priceXof: 12.5 }, ctx),
    ).rejects.toBeInstanceOf(BillingError)
  })

  it('a deactivated tariff drops out of the default list but remains with includeInactive', async () => {
    const t = await createTariff(
      db,
      repos,
      { code: 'OLD', label: 'Ancien', category: 'other', priceXof: 500 },
      ctx,
    )
    await deactivateTariff(db, repos, t.id, ctx)
    expect((await listTariffs(db, repos)).some((x) => x.code === 'OLD')).toBe(false)
    expect((await listTariffs(db, repos, { includeInactive: true })).some((x) => x.code === 'OLD')).toBe(
      true,
    )
  })

  it('seeding the default tariff schedule is IDEMPOTENT', async () => {
    const created = await seedDefaultTariffs(db, repos, ctx)
    expect(created).toBeGreaterThan(0)
    const again = await seedDefaultTariffs(db, repos, ctx)
    expect(again).toBe(0) // replayed → no duplicates
  })

  it('the till collects at the prices but does not set them: a cashier is refused', async () => {
    const cashierCtx: WriteContext = { ...ctx, role: 'Cashier' }
    await expect(
      createTariff(db, repos, { code: 'X-1', label: 'X', category: 'other', priceXof: 100 }, cashierCtx),
    ).rejects.toBeInstanceOf(ForbiddenError)
    await expect(seedDefaultTariffs(db, repos, cashierCtx)).rejects.toBeInstanceOf(ForbiddenError)
    const physicianTariff = await createTariff(
      db,
      repos,
      { code: 'X-2', label: 'Y', category: 'other', priceXof: 100 },
      { ...ctx, role: 'Physician' },
    )
    await expect(
      updateTariff(db, repos, physicianTariff.id, { priceXof: 1 }, cashierCtx),
    ).rejects.toBeInstanceOf(ForbiddenError)
    expect((await listTariffs(db, repos)).map((t) => [t.code, t.priceXof])).toEqual([['X-2', 100]])
  })

  it('a role without cash-desk rights is refused (RBAC guard)', async () => {
    await expect(
      createTariff(db, repos, { code: 'Z', label: 'Z', category: 'other', priceXof: 100 }, noBillingCtx),
    ).rejects.toBeInstanceOf(ForbiddenError)
  })
})

describe('invoice issuance', () => {
  it('issues an invoice with an allocated readable number and a coverage snapshot', async () => {
    const coverage: PatientCoverage = { type: 'amo', payer: 'CANAM', ratePercent: 80 }
    const inv = await createInvoice(
      db,
      repos,
      { patientId, lines: [line(), line({ label: 'Pansement', unitPriceXof: 1000 })], coverage },
      ctx,
    )
    expect(inv.status).toBe('issued')
    // `F-<yy>-<series>-<sequence>`: a workstation not yet numbered uses its X series.
    expect(inv.readableId).toMatch(/^F-\d{2}-(P\d{2,}|X[0-9A-F]{4})-\d{4}$/)
    expect(inv.coverageSnapshot).toEqual(coverage)
    expect(inv.currency).toBe('XOF')
  })

  it('counts in the currency of the facility, and starts its grid at zero outside the franc zone', async () => {
    const site = (await db.singletons.get(SINGLETON.site)) as SiteSingleton
    await db.singletons.put({ ...site, currency: 'EUR' })
    const inv = await createInvoice(
      db,
      repos,
      { patientId, lines: [line({ unitPriceXof: 2_650 })] },
      ctx,
    )
    expect(inv.currency).toBe('EUR')
    // The common prices are in francs: 2 000 of them are not 20 euros.
    await seedDefaultTariffs(db, repos, { ...ctx, role: 'ItAdmin' })
    expect(new Set((await listTariffs(db, repos)).map((t) => t.priceXof))).toEqual(new Set([0]))
  })

  it('allocates sequential invoice numbers', async () => {
    const a = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    const b = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    const seqA = Number(a.readableId.split('-')[3])
    const seqB = Number(b.readableId.split('-')[3])
    expect(seqB).toBe(seqA + 1)
  })

  it('rejects an invoice with no line', async () => {
    await expect(createInvoice(db, repos, { patientId, lines: [] }, ctx)).rejects.toMatchObject({
      reason: 'empty-invoice',
    })
  })

  it('rejects a line with a non-integer price or a quantity < 1', async () => {
    await expect(
      createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 12.5 })] }, ctx),
    ).rejects.toBeInstanceOf(BillingError)
    await expect(
      createInvoice(db, repos, { patientId, lines: [line({ quantity: 0 })] }, ctx),
    ).rejects.toBeInstanceOf(BillingError)
  })

  it('coverage is a frozen SNAPSHOT (independent of the patient once issued)', async () => {
    const inv = await createInvoice(
      db,
      repos,
      { patientId, lines: [line()], coverage: { type: 'self-pay' } },
      ctx,
    )
    // Changing the patient later must not rewrite the invoice's snapshot.
    await repos.patients.update(patientId, { coverage: { type: 'amo', ratePercent: 70 } }, ctx)
    const reloaded = await repos.invoices.get(inv.id)
    expect(reloaded?.coverageSnapshot).toEqual({ type: 'self-pay' })
  })

  it('lists a patient’s invoices, most recent first', async () => {
    await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    const list = await listPatientInvoices(db, repos, patientId)
    expect(list).toHaveLength(2)
    expect(list[0].issuedAt >= list[1].issuedAt).toBe(true)
  })

  it('invoices follow a MERGED record (visible on the surviving record)', async () => {
    // Invoice issued under the secondary record, then that record is merged into a surviving one.
    await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    const survivor = await repos.patients.create(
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
    await repos.patients.update(patientId, { mergedInto: survivor.id }, ctx)
    const list = await listPatientInvoices(db, repos, survivor.id)
    expect(list).toHaveLength(1) // the merged record's invoice surfaces on the survivor
  })
})

describe('cash desk (payments)', () => {
  it('records a payment and updates the balance', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 3000 })] }, ctx)
    await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    const { payments } = (await getInvoiceWithPayments(db, repos, inv.id))!
    expect(settledXof(payments)).toBe(2000)
    expect(invoiceBalanceXof(inv.lines, payments)).toBe(1000)
  })

  it('rejects an amount ≤ 0 or non-integer', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    await expect(
      recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 0 }, ctx),
    ).rejects.toBeInstanceOf(BillingError)
    await expect(
      recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 10.5 }, ctx),
    ).rejects.toBeInstanceOf(BillingError)
  })

  it('refuses more than the balance unless the overpayment was chosen, and writes nothing', async () => {
    const inv = await createInvoice(
      db,
      repos,
      { patientId, lines: [line({ unitPriceXof: 2000 }), line({ unitPriceXof: 325 })] },
      ctx,
    )
    await expect(
      recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2500 }, ctx),
    ).rejects.toMatchObject({ reason: 'overpayment' })
    expect(await listInvoicePayments(db, repos, inv.id)).toHaveLength(0)

    // The exact balance is taken as typed; once settled, one franc more is an overpayment too.
    await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2325 }, ctx)
    await expect(
      recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 1 }, ctx),
    ).rejects.toMatchObject({ reason: 'overpayment' })

    await recordPayment(
      db,
      repos,
      { invoiceId: inv.id, method: 'cash', amountXof: 175, allowOverpayment: true },
      ctx,
    )
    const payments = await listInvoicePayments(db, repos, inv.id)
    expect(payments.map((p) => p.amountXof).sort((a, b) => a - b)).toEqual([175, 2325])
    expect(invoiceBalanceXof(inv.lines, payments)).toBe(-175)
  })

  it('reverses a payment (append-only ledger, zero net effect)', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 5000 })] }, ctx)
    const p = await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 5000 }, ctx)
    const rev = await reversePayment(db, repos, p.id, 'Erreur de saisie', ctx)
    expect(rev.notes).toBe('Erreur de saisie')
    const payments = await listInvoicePayments(db, repos, inv.id)
    expect(payments).toHaveLength(2) // both the original AND the reversal remain (append-only)
    expect(settledXof(payments)).toBe(0)
  })

  it('refuses a blank reversal reason (CAI-06)', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    const p = await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    await expect(reversePayment(db, repos, p.id, '   ', ctx)).rejects.toMatchObject({
      reason: 'missing-reversal-reason',
    })
    expect(await listInvoicePayments(db, repos, inv.id)).toHaveLength(1)
  })

  it('refuses a cashier reversing a payment — billing:reverse is admin-only (CAI-06)', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    const p = await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    const cashierCtx: WriteContext = { ...ctx, role: 'Cashier' }
    await expect(reversePayment(db, repos, p.id, 'Erreur', cashierCtx)).rejects.toBeInstanceOf(
      ForbiddenError,
    )
    expect(await listInvoicePayments(db, repos, inv.id)).toHaveLength(1)
  })

  it('refuses to reverse the same payment twice', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    const p = await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    await reversePayment(db, repos, p.id, 'x', ctx)
    await expect(reversePayment(db, repos, p.id, 'x', ctx)).rejects.toMatchObject({
      reason: 'already-reversed',
    })
    // Witness: the second refusal left the ledger alone (still original + one reversal).
    expect(await listInvoicePayments(db, repos, inv.id)).toHaveLength(2)
  })

  it('refuses to reverse a reversal', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    const p = await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    const rev = await reversePayment(db, repos, p.id, 'x', ctx)
    await expect(reversePayment(db, repos, rev.id, 'x', ctx)).rejects.toMatchObject({
      reason: 'not-reversible',
    })
  })

  it('recordFullCashPayment collects the remaining balance in cash', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 5000 })] }, ctx)
    await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    const p = await recordFullCashPayment(db, repos, inv.id, ctx)
    expect(p.method).toBe('cash')
    expect(p.amountXof).toBe(3000)
    const payments = await listInvoicePayments(db, repos, inv.id)
    expect(invoiceBalanceXof(inv.lines, payments)).toBe(0)
  })

  it('recordFullCashPayment honours a UserPolicy revoke on billing:manage', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    await expect(
      recordFullCashPayment(db, repos, inv.id, {
        ...ctx,
        permissionOverrides: { revoke: ['billing:manage'] },
      }),
    ).rejects.toBeInstanceOf(ForbiddenError)
  })

  it('recordFullBalancePayment collects the balance by mobile money with a reference', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 5000 })] }, ctx)
    await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    const p = await recordFullBalancePayment(
      db,
      repos,
      inv.id,
      { method: 'mobile-money', reference: 'OM-12345' },
      ctx,
    )
    expect(p.method).toBe('mobile-money')
    expect(p.reference).toBe('OM-12345')
    expect(p.amountXof).toBe(3000)
    const payments = await listInvoicePayments(db, repos, inv.id)
    expect(invoiceBalanceXof(inv.lines, payments)).toBe(0)
  })

  it('recordPayment rejects mobile money without a reference', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    await expect(
      recordPayment(db, repos, { invoiceId: inv.id, method: 'mobile-money', amountXof: 2000 }, ctx),
    ).rejects.toMatchObject({ reason: 'missing-reference' })
  })

  it('recordFullBalancePayment collects the balance by third-party payer with a reference', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 5000 })] }, ctx)
    const p = await recordFullBalancePayment(
      db,
      repos,
      inv.id,
      { method: 'insurance-tp', reference: 'PEC CANAM 2026-0999' },
      ctx,
    )
    expect(p.method).toBe('insurance-tp')
    expect(p.reference).toBe('PEC CANAM 2026-0999')
    expect(p.amountXof).toBe(5000)
    const payments = await listInvoicePayments(db, repos, inv.id)
    expect(invoiceBalanceXof(inv.lines, payments)).toBe(0)
  })

  it('keeps the insurer on a third-party share and on its reversal, so the claim nets out', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 5000 })] }, ctx)
    const share = await recordPayment(
      db,
      repos,
      {
        invoiceId: inv.id,
        method: 'insurance-tp',
        amountXof: 4000,
        reference: 'PEC-9',
        insurer: ' CANAM ',
      },
      ctx,
    )
    const reversal = await reversePayment(db, repos, share.id, 'Mauvais organisme', ctx)
    const payments = await listInvoicePayments(db, repos, inv.id)
    expect(payments.map((p) => [p.direction, p.insurer]).sort()).toEqual([
      ['in', 'CANAM'],
      ['reversal', 'CANAM'],
    ])
    expect(reversal.insurer).toBe('CANAM')
    // A cash payment never carries an insurer, whatever the caller passes.
    const cash = await recordPayment(
      db,
      repos,
      { invoiceId: inv.id, method: 'cash', amountXof: 1000, insurer: 'CANAM' },
      ctx,
    )
    expect(cash.insurer).toBeUndefined()
  })

  it('a partial recordPayment leaves a balance on the invoice', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 5000 })] }, ctx)
    await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    const payments = await listInvoicePayments(db, repos, inv.id)
    expect(invoiceBalanceXof(inv.lines, payments)).toBe(3000)
  })

  it('recordPayment waiver with a reason records the reference', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 1500 })] }, ctx)
    const p = await recordPayment(
      db,
      repos,
      { invoiceId: inv.id, method: 'waiver', amountXof: 1500, reference: 'Indigence' },
      ctx,
    )
    expect(p.method).toBe('waiver')
    expect(p.reference).toBe('Indigence')
  })
})

describe('invoice voiding', () => {
  it('voids an invoice with NO payment and keeps it (void status)', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    const voided = await voidInvoice(db, repos, inv.id, 'Doublon', ctx)
    expect(voided.status).toBe('void')
    expect(voided.voidReason).toBe('Doublon')
    // Kept (never destroyed) → still readable.
    expect(await repos.invoices.get(inv.id)).toBeDefined()
  })

  it('refuses to void while an active payment remains', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    const p = await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    await expect(voidInvoice(db, repos, inv.id, 'x', ctx)).rejects.toMatchObject({
      reason: 'invoice-has-payments',
    })
    // Once reversed, voiding becomes possible again.
    await reversePayment(db, repos, p.id, 'x', ctx)
    const voided = await voidInvoice(db, repos, inv.id, 'x', ctx)
    expect(voided.status).toBe('void')
  })

  it('a voided invoice rejects any new payment', async () => {
    const inv = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    await voidInvoice(db, repos, inv.id, 'x', ctx)
    await expect(
      recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 1000 }, ctx),
    ).rejects.toMatchObject({ reason: 'invoice-void' })
  })
})

/**
 * Receipts are numbered per workstation, offline included, so two workstations that took payments
 * without a network can never hand out the same number.
 */
describe('receipt numbers', () => {
  async function setStation(
    stationNo: number | undefined,
    deviceId = '0f3c9a2e-1111-4aaa-8bbb-000000000001',
  ) {
    await db.singletons.put({ key: SINGLETON.device, deviceId, createdAt: nowIso(), stationNo })
  }

  it('numbers each payment in this workstation’s own series, continuously, reversals included', async () => {
    await setStation(3)
    const inv = await createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 5000 })] }, ctx)
    const year = nowIso().slice(0, 4)
    const first = await recordPayment(
      db,
      repos,
      { invoiceId: inv.id, method: 'cash', amountXof: 2000 },
      ctx,
    )
    const second = await recordPayment(
      db,
      repos,
      { invoiceId: inv.id, method: 'mobile-money', amountXof: 1000, reference: 'MM-0001' },
      ctx,
    )
    const reversal = await reversePayment(db, repos, second.id, 'Erreur de saisie', ctx)
    expect(first.receiptNo).toBe(`R-${year}-P03-000001`)
    expect(second.receiptNo).toBe(`R-${year}-P03-000002`)
    // A reversal is a new entry in the ledger, so it is a new receipt too.
    expect(reversal.receiptNo).toBe(`R-${year}-P03-000003`)
  })

  it('keeps two workstations apart even when both start their count offline', async () => {
    await setStation(1)
    const inv = await createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 9000 })] }, ctx)
    const a = await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 1000 }, ctx)
    // The same database standing in for a second workstation: another station, its own counter.
    await setStation(2)
    const b = await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 1000 }, ctx)
    expect(a.receiptNo).toMatch(/-P01-000001$/)
    expect(b.receiptNo).toMatch(/-P02-000001$/)
    expect(a.receiptNo).not.toBe(b.receiptNo)
  })

  it('numbers invoices in the workstation’s series too, so two offline workstations never share one', async () => {
    await setStation(1)
    const a = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    await setStation(2)
    const b = await createInvoice(db, repos, { patientId, lines: [line()] }, ctx)
    expect(a.readableId).toMatch(/^F-\d{2}-P01-0001$/)
    expect(b.readableId).toMatch(/^F-\d{2}-P02-0001$/)
  })

  it('numbers a workstation the server has not numbered yet in a series no server code can take', () => {
    expect(stationSeries({ deviceId: '0f3c9a2e-1111-4aaa-8bbb-000000000001', stationNo: 7 })).toBe('P07')
    expect(stationSeries({ deviceId: '0f3c9a2e-1111-4aaa-8bbb-000000000001' })).toBe('X0F3C')
    expect(stationSeries(undefined)).toBe('X0000')
  })
})

/**
 * Each workstation closes its own day — expected totals from its receipt series, counted amounts,
 * variance justified, one closing per series+day.
 */
describe('cash closing', () => {
  async function setStation(stationNo: number) {
    await db.singletons.put({
      key: SINGLETON.device,
      deviceId: '0f3c9a2e-1111-4aaa-8bbb-000000000001',
      createdAt: nowIso(),
      stationNo,
    })
  }

  it('closes the day with expected totals from this workstation’s receipts', async () => {
    await setStation(3)
    const inv = await createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 5000 })] }, ctx)
    await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 3000 }, ctx)
    await recordPayment(
      db,
      repos,
      { invoiceId: inv.id, method: 'mobile-money', amountXof: 2000, reference: 'MM-9' },
      ctx,
    )
    const draft = await prepareCashClosing(db, repos)
    expect(draft.stationSeries).toBe('P03')
    expect(draft.existing).toBeNull()
    expect(draft.expected).toEqual([
      { method: 'cash', expectedXof: 3000 },
      { method: 'mobile-money', expectedXof: 2000 },
    ])
    const cash = { method: 'cash', countedXof: 3000 } as const
    await expect(closeCashDay(db, repos, { counts: [cash] }, ctx)).rejects.toMatchObject({
      reason: 'invalid-count',
    })
    const closed = await closeCashDay(
      db,
      repos,
      { counts: [cash, { method: 'mobile-money', countedXof: 2000 }] },
      ctx,
    )
    expect(closed.stationSeries).toBe('P03')
    expect(closed.businessDate).toBe(draft.businessDate)
    expect(closed.counts.find((c) => c.method === 'cash')?.expectedXof).toBe(3000)
  })

  it('refuses a variance without a reason, and a second closing of the same day', async () => {
    await setStation(1)
    const inv = await createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 2000 })] }, ctx)
    await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    const draft = await prepareCashClosing(db, repos)
    const short = [{ method: 'cash', countedXof: 1500 }] as const
    await expect(closeCashDay(db, repos, { counts: [...short] }, ctx)).rejects.toMatchObject({
      reason: 'closing-variance-unjustified',
    })
    const closed = await closeCashDay(
      db,
      repos,
      { counts: [...short], varianceReason: 'Monnaie manquante' },
      ctx,
    )
    expect(closed.varianceReason).toBe('Monnaie manquante')
    await expect(
      closeCashDay(db, repos, { counts: [...short], businessDate: draft.businessDate }, ctx),
    ).rejects.toMatchObject({ reason: 'already-closed' })
  })

  it('expects what the journal holds when the day closes, not when the screen was opened', async () => {
    await setStation(1)
    const inv = await createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 5000 })] }, ctx)
    await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 2000 }, ctx)
    await prepareCashClosing(db, repos)
    await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 1000 }, ctx)
    const close = (countedXof: number) =>
      closeCashDay(db, repos, { counts: [{ method: 'cash', countedXof }] }, ctx)
    await expect(close(2000)).rejects.toMatchObject({ reason: 'closing-variance-unjustified' })
    expect((await close(3000)).counts).toEqual([{ method: 'cash', expectedXof: 3000, countedXof: 3000 }])
  })

  it('isWorkstationCashDayClosed is false before close and true after', async () => {
    await setStation(1)
    expect(await isWorkstationCashDayClosed(db, repos)).toBe(false)
    const inv = await createInvoice(db, repos, { patientId, lines: [line({ unitPriceXof: 1000 })] }, ctx)
    await recordPayment(db, repos, { invoiceId: inv.id, method: 'cash', amountXof: 1000 }, ctx)
    await closeCashDay(db, repos, { counts: [{ method: 'cash', countedXof: 1000 }] }, ctx)
    expect(await isWorkstationCashDayClosed(db, repos)).toBe(true)
  })
})

describe('coverage bordereaux sources (CAI-10)', () => {
  it('loads insurance-tp settlements and insurance invoices for the period', async () => {
    const coverage: PatientCoverage = {
      type: 'amo',
      payer: 'CANAM',
      memberId: 'AMO-99',
      ratePercent: 70,
      directBilling: true,
    }
    const covered = await createInvoice(
      db,
      repos,
      { patientId, lines: [line({ unitPriceXof: 7000 })], coverage },
      ctx,
    )
    await recordPayment(db, repos, { invoiceId: covered.id, method: 'cash', amountXof: 3000 }, ctx)
    await recordPayment(
      db,
      repos,
      {
        invoiceId: covered.id,
        method: 'insurance-tp',
        amountXof: 4000,
        reference: 'PEC CANAM TEST',
      },
      ctx,
    )
    // Self-pay invoice — must not appear as a claim, and its cash payment must not be a settlement.
    const selfPay = await createInvoice(
      db,
      repos,
      { patientId, lines: [line({ unitPriceXof: 2000 })], coverage: { type: 'self-pay' } },
      ctx,
    )
    await recordPayment(db, repos, { invoiceId: selfPay.id, method: 'cash', amountXof: 2000 }, ctx)

    const today = nowIso().slice(0, 10)
    const { settlements, invoices, paymentsByInvoice } = await loadCoverageBordereauxSources(
      db,
      repos,
      today,
      today,
    )
    expect(settlements).toHaveLength(1)
    expect(settlements[0].method).toBe('insurance-tp')
    expect(settlements[0].reference).toBe('PEC CANAM TEST')
    expect(invoices.some((i) => i.id === covered.id)).toBe(true)
    expect(invoices.find((i) => i.id === covered.id)?.coverageSnapshot?.payer).toBe('CANAM')
    expect(paymentsByInvoice.get(covered.id)?.length).toBe(2)
  })
})
