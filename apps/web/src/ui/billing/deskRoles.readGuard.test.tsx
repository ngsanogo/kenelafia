// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { installReadGuard } from '@/repo/db/readGuardMiddleware'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { ReadGuard } from '@/auth/readGuard'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { createInvoice, recordPayment } from '@/repo/billing'
import { patientCashQueueSummary } from '@/repo/cashQueue'
import { markEncounterSensitive, startEncounter } from '@/repo/clinical'
import { NEUTRAL_CONSULTATION_LINE_LABEL } from '@kenelafia/domain/encounterBilling'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Role } from '@kenelafia/api-contract'
import { S, fmt } from '@/i18n'
import { InvoiceDetail } from './InvoiceDetail'
import { CashQueuePanel } from './CashQueuePanel'
import { FinancialReportPanel } from './FinancialReportPanel'
import { moneyText } from '@/ui/common/moneyText'

const inFrancs = (amount: number) => moneyText(amount, 'XOF')

/**
 * The cash desk as the two desk roles see it in the app, where every read is judged by the session's
 * role (`readGuardMiddleware` on the database, `ReadGuard` on the repositories).
 *
 * Neither the cashier nor the secretary holds `clinical:read`, so an invoice billed from a visit
 * must never require it: the invoice, its receipt after a collection and the takings report must all
 * succeed for a desk role — a suite built without a guard would not catch a regression here. These
 * cases build the runtime the way the app does and switch the guard to the desk role before opening
 * the screen.
 */
let counter = 0
let db: KenelafiaDB
let repos: Repositories
let guard: ReadGuard
let rt: AppRuntime
let patientId: string
let invoiceId: string
let invoiceNo: string

const site: SiteSingleton = {
  key: SINGLETON.site,
  siteId: 'site-1',
  name: 'Cabinet Médical',
  codePrefix: 'CAB',
  createdAt: nowIso(),
  enrolledBy: 'admin-1',
}
const admin: WriteContext = {
  siteId: site.siteId,
  deviceId: 'device-1',
  userId: 'admin-1',
  userName: 'Admin',
  role: 'ItAdmin',
}
const physician: WriteContext = {
  ...admin,
  userId: 'physician-1',
  userName: 'Dr Awa Diarra',
  role: 'Physician',
}

function sessionAs(role: Role): Session {
  return {
    user: { id: `${role}-1`, name: 'Caisse', username: 'caisse', role },
    ctx: { ...admin, userId: `${role}-1`, userName: 'Caisse', role },
  } as unknown as Session
}

beforeEach(async () => {
  // Mid-month at noon: the takings report opens on the current month, whatever the zone.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-14T12:00:00.000Z'))
  db = openDb(`test-desk-roles-${counter++}`)
  guard = new ReadGuard()
  guard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
  // As `createRuntime` does: the guard on the database itself, before it opens.
  installReadGuard(db, guard)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp, guard)
  rt = { db, repos, readGuard: guard } as unknown as AppRuntime
  await db.singletons.put(site)
  await repos.users.create(
    { id: physician.userId, name: 'Dr Awa Diarra', username: 'adiarra', role: 'Physician' },
    admin,
  )
  const patient = await repos.patients.create(
    {
      family: 'Dembélé',
      given: ['Salimata'],
      gender: 'female',
      birthDate: '1990-03-02',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    admin,
  )
  patientId = patient.id
  // The physician sees the patient, then the visit is billed.
  const visit = await startEncounter(
    db,
    repos,
    { patientId, typeCode: 'CONSULT', typeLabel: 'Consultation', at: nowIso() },
    physician,
  )
  const invoice = await createInvoice(
    db,
    repos,
    {
      patientId,
      encounterId: visit.id,
      lines: [
        { label: 'Dépistage VIH', category: 'investigation', unitPriceXof: 2000, quantity: 1 },
        { label: 'Paracétamol 500 mg', category: 'medication', unitPriceXof: 325, quantity: 1 },
      ],
    },
    admin,
  )
  invoiceId = invoice.id
  invoiceNo = invoice.readableId
  // Marked sensitive after it was billed: the till must still never print the act.
  await markEncounterSensitive(db, repos, visit.id, true, physician)
})

afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  db.close()
  await Dexie.delete(db.name)
})

describe.each(['Cashier', 'MedicalSecretary'] as const)('the cash desk as %s', (role) => {
  beforeEach(() => {
    guard.set({ kind: 'session', ctx: { role } })
  })

  it('opens an invoice billed from a visit: who, what, amounts and date, never the act', async () => {
    render(
      <InvoiceDetail
        rt={rt}
        session={sessionAs(role)}
        site={site}
        invoiceId={invoiceId}
        onBack={() => {}}
      />,
    )

    expect(
      await screen.findByRole('heading', { name: fmt(S.billing.invoiceNo, { no: invoiceNo }) }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText(/Dembélé Salimata/)).toBeInTheDocument()
    expect(screen.getAllByText(inFrancs(2325)).length).toBeGreaterThan(0)
    // Both lines neutralised: the visit is sensitive.
    expect(screen.getAllByText(NEUTRAL_CONSULTATION_LINE_LABEL)).toHaveLength(2)
    expect(screen.queryByText('Dépistage VIH')).not.toBeInTheDocument()
  })

  it('collects from the queue and prints the receipt, the act of a sensitive visit neutralised', async () => {
    render(<CashQueuePanel rt={rt} session={sessionAs(role)} site={site} onOpenInvoice={() => {}} />)

    fireEvent.click(
      await screen.findByRole('button', {
        name: fmt(S.billing.quickPayCash, { amount: inFrancs(2325) }),
      }),
    )

    // The receipt overlay, not a role error.
    const print = await screen.findByRole('button', { name: /imprimer/i })
    const receipt = print.closest('.printable') as HTMLElement
    expect(within(receipt).getByText(/Dembélé Salimata/)).toBeInTheDocument()
    expect(within(receipt).getAllByText(NEUTRAL_CONSULTATION_LINE_LABEL)).toHaveLength(2)
    expect(within(receipt).queryByText('Dépistage VIH')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    const payments = await db.payments.where('invoiceId').equals(invoiceId).toArray()
    expect(payments.map((p) => p.amountXof)).toEqual([2325])
  })

  it('computes the takings and credits them to the clinician who saw the patient', async () => {
    guard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
    await recordPayment(db, repos, { invoiceId, method: 'cash', amountXof: 2325 }, admin)
    guard.set({ kind: 'session', ctx: { role } })
    render(<FinancialReportPanel rt={rt} site={site} onBack={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: S.billing.financialCompute }))

    const table = await screen.findByRole('table', { name: S.billing.financialByClinician })
    expect(within(table).getByRole('rowheader', { name: 'Dr Awa Diarra' })).toBeInTheDocument()
    expect(within(table).getByText(inFrancs(2325))).toBeInTheDocument()
    expect(screen.queryByText(S.billing.financialLoadError)).not.toBeInTheDocument()
  })

  it('counts the unpaid invoice for the badge of the chart’s billing tab', async () => {
    // The desk holds no pharmacy:write: the dispensing lines are not its to read.
    const summary = await patientCashQueueSummary(db, repos, patientId, { dispensing: false })

    expect(summary).toEqual({ unpaidInvoices: 1, unbilledLines: 0, balanceDueXof: 2325 })
  })
})
