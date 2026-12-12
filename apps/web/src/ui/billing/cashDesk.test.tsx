// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
import {
  closeCashDay,
  createInvoice,
  listInvoicePayments,
  recordPayment,
  reversePayment,
} from '@/repo/billing'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { S, fmt } from '@/i18n'
import { inTimeZone } from '@/test/timeZone'
import { InvoiceDetail } from './InvoiceDetail'
import { QuickCashPayButton } from './QuickCashPayButton'
import { BillingReceiptOverlay } from './BillingReceiptOverlay'
import { CashClosingPanel } from './CashClosingPanel'
import { InvoiceList } from './InvoiceList'
import { InvoiceEditor } from './InvoiceEditor'
import { CashQueuePanel } from './CashQueuePanel'
import { CoverageBordereauxPanel } from './CoverageBordereauxPanel'
import { PatientIndex } from '@/repo/patientIndex'
import { moneyText } from '@/ui/common/moneyText'

const inFrancs = (amount: number) => moneyText(amount, 'XOF')

/**
 * The cash desk as a cashier works it, on the real repositories under the cashier's read guard:
 * what is typed is what the journal records, and what the paper says is what the journal holds.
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
  address: '1 avenue de la Clinique',
  phone: '+000 00 00 00 00',
}
const admin: WriteContext = {
  siteId: site.siteId,
  deviceId: 'device-1',
  userId: 'admin-1',
  userName: 'Admin',
  role: 'ItAdmin',
}
const cashier: WriteContext = {
  ...admin,
  userId: 'cashier-1',
  userName: 'Mariam Caisse',
  role: 'Cashier',
}
const cashierSession = {
  user: { id: cashier.userId, name: cashier.userName, username: 'mcaisse', role: 'Cashier' },
  ctx: cashier,
} as unknown as Session

beforeEach(async () => {
  db = openDb(`test-cash-desk-${counter++}`)
  guard = new ReadGuard()
  guard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
  installReadGuard(db, guard)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp, guard)
  rt = { db, repos, readGuard: guard } as unknown as AppRuntime
  await db.singletons.put(site)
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
  const invoice = await createInvoice(
    db,
    repos,
    {
      patientId: patient.id,
      lines: [
        { label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 },
        { label: 'Paracétamol 500 mg', category: 'medication', unitPriceXof: 325, quantity: 1 },
      ],
    },
    admin,
  )
  invoiceId = invoice.id
  invoiceNo = invoice.readableId
  guard.set({ kind: 'session', ctx: { role: 'Cashier' } })
})

afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(db.name)
})

/** Types an amount the way a cashier does: the field takes it when it loses the focus. */
function typeAmount(value: string) {
  const field = screen.getByLabelText(fmt(S.billing.amount, { currency: 'FCFA' }))
  fireEvent.change(field, { target: { value } })
  fireEvent.blur(field)
}

async function recordedAmounts(): Promise<number[]> {
  const payments = await listInvoicePayments(db, repos, invoiceId)
  return payments.map((p) => p.amountXof).sort((a, b) => a - b)
}

describe('amounts are exact to the franc', () => {
  it('records a partial cash payment of 700 as 700, not snapped to 500', async () => {
    const onPaid = vi.fn()
    render(
      <QuickCashPayButton
        rt={rt}
        session={cashierSession}
        invoiceId={invoiceId}
        invoiceNo={invoiceNo}
        payer="Dembélé Salimata"
        balanceXof={2325}
        onPaid={onPaid}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: new RegExp(S.billing.quickPayPartial) }))
    typeAmount('700')
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: S.billing.savePayment }),
    )

    await waitFor(() => expect(onPaid).toHaveBeenCalledWith(invoiceId))
    expect(await recordedAmounts()).toEqual([700])
  })

  it('records 1 325 typed on the invoice as 1 325, and the rest owed is 1 000', async () => {
    render(
      <InvoiceDetail
        rt={rt}
        session={cashierSession}
        site={site}
        invoiceId={invoiceId}
        onBack={() => {}}
      />,
    )
    await screen.findByRole('heading', { name: fmt(S.billing.invoiceNo, { no: invoiceNo }) })
    typeAmount('1325')
    fireEvent.click(screen.getByRole('button', { name: S.billing.savePayment }))

    await waitFor(async () => expect(await recordedAmounts()).toEqual([1325]))
    const owed = await screen.findByRole('rowheader', { name: S.billing.balance })
    await waitFor(() => expect(owed.closest('tr')).toHaveTextContent(inFrancs(1000)))
    expect(screen.queryByRole('rowheader', { name: S.billing.statusOverpaid })).not.toBeInTheDocument()
  })

  it('takes more than the balance only once the cashier ticks the overpayment', async () => {
    render(
      <InvoiceDetail
        rt={rt}
        session={cashierSession}
        site={site}
        invoiceId={invoiceId}
        onBack={() => {}}
      />,
    )
    await screen.findByRole('heading', { name: fmt(S.billing.invoiceNo, { no: invoiceNo }) })
    typeAmount('2500')

    const save = screen.getByRole('button', { name: S.billing.savePayment })
    expect(save).toBeDisabled()
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: fmt(S.billing.overpaymentChoice, { amount: inFrancs(175) }),
      }),
    )
    expect(save).toBeEnabled()
    fireEvent.click(save)

    await waitFor(async () => expect(await recordedAmounts()).toEqual([2500]))
    // The sum says "overpaid 175", never "still owed -175".
    const overpaid = await screen.findByRole('rowheader', { name: S.billing.statusOverpaid })
    expect(overpaid.closest('tr')).toHaveTextContent(inFrancs(175))
    expect(screen.queryByText(inFrancs(-175))).not.toBeInTheDocument()
  })
})

describe('mobile money', () => {
  it('records the operator chosen from the list with the transaction reference, and prints both', async () => {
    const onPaid = vi.fn()
    render(
      <QuickCashPayButton
        rt={rt}
        session={cashierSession}
        invoiceId={invoiceId}
        invoiceNo={invoiceNo}
        payer="Dembélé Salimata"
        balanceXof={2325}
        onPaid={onPaid}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: new RegExp(S.billing.methodMobileMoney) }))
    const dialog = screen.getByRole('dialog')
    const operators = within(dialog).getByRole('group', { name: S.billing.operator })
    expect(
      within(operators)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Orange Money', 'Moov Money', 'Wave', 'MTN MoMo', S.billing.operatorOther])
    fireEvent.click(within(operators).getByRole('button', { name: 'Wave' }))
    fireEvent.change(within(dialog).getByLabelText(S.billing.reference), {
      target: { value: 'WV-4471' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: S.billing.savePayment }))
    await waitFor(() => expect(onPaid).toHaveBeenCalledWith(invoiceId))

    const [payment] = await listInvoicePayments(db, repos, invoiceId)
    expect(payment).toMatchObject({
      method: 'mobile-money',
      mobileMoneyOperator: 'wave',
      reference: 'WV-4471',
      amountXof: 2325,
    })
    cleanup()
    render(<BillingReceiptOverlay rt={rt} site={site} invoiceId={invoiceId} onClose={() => {}} />)
    const print = await screen.findByRole('button', { name: /imprimer/i })
    const line = within(print.closest('.printable') as HTMLElement)
      .getByText(new RegExp(payment.receiptNo))
      .closest('li') as HTMLElement
    expect(line).toHaveTextContent(`${S.billing.methodMobileMoney} · Wave · WV-4471`)
  })
})

describe('mobile money on the invoice', () => {
  it('asks the operator before recording, then records it', async () => {
    render(
      <InvoiceDetail
        rt={rt}
        session={cashierSession}
        site={site}
        invoiceId={invoiceId}
        onBack={() => {}}
      />,
    )
    await screen.findByRole('heading', { name: fmt(S.billing.invoiceNo, { no: invoiceNo }) })
    fireEvent.click(
      within(screen.getByRole('group', { name: S.billing.method })).getByRole('button', {
        name: S.billing.methodMobileMoney,
      }),
    )
    fireEvent.change(screen.getByLabelText(S.billing.reference), { target: { value: 'OM-88' } })
    fireEvent.click(screen.getByRole('button', { name: S.billing.savePayment }))
    expect(await screen.findByText(S.billing.operatorRequired)).toBeInTheDocument()
    expect(await recordedAmounts()).toEqual([])

    fireEvent.click(
      within(screen.getByRole('group', { name: S.billing.operator })).getByRole('button', {
        name: 'Orange Money',
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: S.billing.savePayment }))
    await waitFor(async () => expect(await recordedAmounts()).toEqual([2325]))
    const [payment] = await listInvoicePayments(db, repos, invoiceId)
    expect(payment).toMatchObject({ mobileMoneyOperator: 'orange-money', reference: 'OM-88' })
  })
})

describe('the printed receipt', () => {
  inTimeZone('Africa/Abidjan')

  it('names the facility and, for each payment that stands, when and by whom it was taken', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-14T12:00:00.000Z'))
    try {
      const kept = await recordPayment(
        db,
        repos,
        { invoiceId, method: 'cash', amountXof: 1000 },
        cashier,
      )
      // A till error the administrator corrected: neither line belongs on the patient's paper.
      vi.setSystemTime(new Date('2026-10-14T12:05:00.000Z'))
      guard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
      const mistaken = await recordPayment(
        db,
        repos,
        { invoiceId, method: 'cash', amountXof: 500 },
        admin,
      )
      await reversePayment(db, repos, mistaken.id, 'Saisie en double', admin)
      guard.set({ kind: 'session', ctx: { role: 'Cashier' } })

      render(<BillingReceiptOverlay rt={rt} site={site} invoiceId={invoiceId} onClose={() => {}} />)
      const print = await screen.findByRole('button', { name: /imprimer/i })
      const receipt = print.closest('.printable') as HTMLElement

      expect(receipt).toHaveTextContent(site.name)
      expect(receipt).toHaveTextContent('1 avenue de la Clinique')
      expect(receipt).toHaveTextContent('+000 00 00 00 00')
      const line = within(receipt).getByText(new RegExp(kept.receiptNo)).closest('li') as HTMLElement
      expect(line).toHaveTextContent('14 oct. 2026')
      expect(line).toHaveTextContent('12:00')
      expect(line).toHaveTextContent(fmt(S.billing.receiptCashier, { name: 'Mariam Caisse' }))
      expect(within(receipt).queryByText(new RegExp(mistaken.receiptNo))).not.toBeInTheDocument()
      expect(receipt).not.toHaveTextContent(S.billing.reversal)
      expect(within(receipt).getAllByRole('listitem')).toHaveLength(1)
      // The journal's net: 1 000 taken, 1 325 still owed.
      expect(within(receipt).getByText(S.billing.receiptTotalPaid).parentElement).toHaveTextContent(
        inFrancs(1000),
      )
      expect(within(receipt).getByText(S.billing.receiptBalance).parentElement).toHaveTextContent(
        inFrancs(1325),
      )
      // The paper names the facility, not the software.
      expect(receipt).not.toHaveTextContent(S.documents.generatedBy)
    } finally {
      vi.useRealTimers()
    }
  })

  it('prints an overpayment as such, never a negative balance due', async () => {
    guard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
    await recordPayment(
      db,
      repos,
      { invoiceId, method: 'cash', amountXof: 2500, allowOverpayment: true },
      cashier,
    )
    guard.set({ kind: 'session', ctx: { role: 'Cashier' } })
    render(<BillingReceiptOverlay rt={rt} site={site} invoiceId={invoiceId} onClose={() => {}} />)

    const print = await screen.findByRole('button', { name: /imprimer/i })
    const receipt = print.closest('.printable') as HTMLElement
    expect(within(receipt).getByText(S.billing.statusOverpaid).parentElement).toHaveTextContent(
      inFrancs(175),
    )
    expect(within(receipt).queryByText(S.billing.receiptBalance)).not.toBeInTheDocument()
    expect(within(receipt).queryByText(inFrancs(-175))).not.toBeInTheDocument()
  })
})

/** Named with its required mark until the day is closed. */
const countedField = new RegExp(`^${S.billing.closingCounted}`)

describe('the day closing', () => {
  it('once closed, shows what was counted, the gap and its reason', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-14T12:00:00.000Z'))
    try {
      await recordPayment(db, repos, { invoiceId, method: 'cash', amountXof: 2325 }, cashier)
      render(<CashClosingPanel rt={rt} session={cashierSession} onBack={() => {}} />)
      const counted = await screen.findByRole('textbox', { name: countedField })
      fireEvent.change(counted, { target: { value: '2200' } })
      fireEvent.blur(counted)
      fireEvent.change(await screen.findByLabelText(S.billing.closingVarianceReason), {
        target: { value: 'Billet de 500 rendu en trop' },
      })
      fireEvent.click(screen.getByRole('button', { name: S.billing.closingSubmit }))

      expect(await screen.findByText(S.billing.closingDone)).toBeInTheDocument()
      // Wait for the panel to read the day back as closed: the gap is also on screen while typing,
      // so only the reloaded, closed state proves what a closed day shows.
      expect(await screen.findByText(S.billing.closingAlreadyDone)).toBeInTheDocument()
      // The saved closing: 2 200 counted against 2 325 expected.
      expect(screen.getByText(fmt(S.billing.closingGap, { amount: inFrancs(-125) }))).toBeInTheDocument()
      expect(screen.getByLabelText(S.billing.closingCounted)).toHaveDisplayValue(/^2\D?200$/)
      expect(screen.getByLabelText(S.billing.closingVarianceReason)).toHaveValue(
        'Billet de 500 rendu en trop',
      )
      expect(screen.queryByRole('button', { name: S.billing.closingSubmit })).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the billing screen after the day is closed', () => {
  it('warns once at the top, not under every invoice of the queue', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-14T12:00:00.000Z'))
    try {
      guard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
      const patient = await repos.patients.create(
        {
          family: 'Traoré',
          given: ['Modibo'],
          gender: 'male',
          birthDate: '1980-06-30',
          birthDatePrecision: 'day',
          birthDateEstimated: false,
        },
        admin,
      )
      await createInvoice(
        db,
        repos,
        {
          patientId: patient.id,
          lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
        },
        admin,
      )
      guard.set({ kind: 'session', ctx: { role: 'Cashier' } })
      await closeCashDay(db, repos, { counts: [{ method: 'cash', countedXof: 0 }] }, cashier)

      render(
        <InvoiceList
          rt={rt}
          session={cashierSession}
          site={site}
          onOpen={() => {}}
          onNew={() => {}}
          onOpenTariffs={() => {}}
          onOpenClosing={() => {}}
          onOpenFinancial={() => {}}
          onOpenBordereaux={() => {}}
        />,
      )

      // Two invoices wait in the queue, each with its collect button…
      expect(
        await screen.findByRole('button', {
          name: fmt(S.billing.quickPayCash, { amount: inFrancs(2325) }),
        }),
      ).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: fmt(S.billing.quickPayCash, { amount: inFrancs(2000) }) }),
      ).toBeInTheDocument()
      // …and the closed day is said once.
      await waitFor(() =>
        expect(screen.getAllByText(S.billing.collectAfterClosingWarning)).toHaveLength(1),
      )
      // The screen no longer claims to work wholly offline: it is online-first.
      expect(screen.getByRole('heading', { name: S.billing.title }).parentElement).not.toHaveTextContent(
        /hors-ligne/,
      )
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a new invoice on an empty price list', () => {
  it('says the grid is empty without offering the cashier to load prices', async () => {
    guard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
    const patients = await repos.patients.listActive()
    guard.set({ kind: 'session', ctx: { role: 'Cashier' } })
    const index = new PatientIndex()
    index.replaceAll(patients)
    render(
      <InvoiceEditor
        rt={{ ...rt, patientIndex: index }}
        session={cashierSession}
        onIssued={() => {}}
        onCancel={() => {}}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: /Dembélé Salimata/ }))

    expect(await screen.findByText(new RegExp(S.billing.catalogEmpty))).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.billing.seedCatalog })).not.toBeInTheDocument()
  })
})

describe('a third-party (tiers-payant) settlement', () => {
  it('names the insurer, stays out of the drawer count, and is claimed under that insurer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-14T12:00:00.000Z'))
    try {
      // The patient is covered: the desk is offered that insurer, and keeps it.
      guard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
      await repos.patients.update(patientId, { coverage: { type: 'amo', payer: 'CANAM' } }, admin)
      guard.set({ kind: 'session', ctx: { role: 'Cashier' } })
      render(<CashQueuePanel rt={rt} session={cashierSession} site={site} onOpenInvoice={() => {}} />)
      fireEvent.click(
        await screen.findByRole('button', { name: new RegExp(S.billing.quickPayMethodInsurance) }),
      )
      const dialog = screen.getByRole('dialog')
      expect(within(dialog).getByLabelText(S.billing.insurer)).toHaveValue('CANAM')
      const amount = within(dialog).getByLabelText(fmt(S.billing.amount, { currency: 'FCFA' }))
      fireEvent.change(amount, { target: { value: '1000' } })
      fireEvent.blur(amount)
      fireEvent.change(within(dialog).getByLabelText(S.billing.reference), {
        target: { value: 'PEC-1' },
      })
      fireEvent.click(within(dialog).getByRole('button', { name: S.billing.saveInsurerShare }))
      await waitFor(async () => expect(await recordedAmounts()).toEqual([1000]))
      const [share] = await listInvoicePayments(db, repos, invoiceId)
      expect(share).toMatchObject({ method: 'insurance-tp', insurer: 'CANAM', reference: 'PEC-1' })
      cleanup()

      // The patient pays the rest in cash; the closing counts that, and only that.
      await recordPayment(db, repos, { invoiceId, method: 'cash', amountXof: 1325 }, cashier)
      render(<CashClosingPanel rt={rt} session={cashierSession} onBack={() => {}} />)
      expect(await screen.findAllByRole('textbox', { name: countedField })).toHaveLength(1)
      expect(screen.getByText(S.billing.methodCash).parentElement).toHaveTextContent(inFrancs(1325))
      expect(screen.queryByText(S.billing.methodInsuranceTp)).not.toBeInTheDocument()
      expect(screen.getByText(S.billing.closingToRecover).parentElement).toHaveTextContent(
        inFrancs(1000),
      )
      cleanup()

      // The claims list it under CANAM, not "insurer unknown": the invoice froze no coverage.
      render(<CoverageBordereauxPanel rt={rt} site={site} onBack={() => {}} />)
      fireEvent.click(screen.getByRole('button', { name: S.billing.financialCompute }))
      expect(await screen.findByRole('heading', { name: 'CANAM' })).toBeInTheDocument()
      expect(
        screen.queryByRole('heading', { name: S.billing.bordereauxUnassigned }),
      ).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a waiver', () => {
  it('is granted by a button that says so, not « Encaisser »', async () => {
    render(<CashQueuePanel rt={rt} session={cashierSession} site={site} onOpenInvoice={() => {}} />)
    fireEvent.click(
      await screen.findByRole('button', { name: new RegExp(S.billing.quickPayMethodWaiver) }),
    )
    const dialog = screen.getByRole('dialog')

    expect(within(dialog).getByRole('button', { name: S.billing.saveWaiver })).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: S.billing.savePayment })).toBeNull()
  })
})
