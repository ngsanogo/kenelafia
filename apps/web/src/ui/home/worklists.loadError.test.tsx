// @vitest-environment jsdom
/**
 * Worklist and screen read honesty: outside the patient chart, a failed IndexedDB read or
 * decrypt must surface as `role="alert"`, never as the component's empty copy ("nobody waiting",
 * "no pending exam", "nothing to follow up"). One case per component that reads through
 * `useLoadable`; the contract itself (stale reads, retry, same-render reset) is pinned against the
 * hook in `ui/useLoadable.test.tsx`, and the chart panels have their own file
 * (`ui/patient/chartPanels.loadError.test.tsx`). This file proves each component is actually WIRED to
 * the hook: the alert is awaited first, so the absence of the empty copy is asserted against a
 * witness, not against a read that has not settled yet (docs/testing.md §2.3).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { ModuleNav } from '@/ui/modules/contract'

const upcomingAppointments = vi.hoisted(() => vi.fn())
const listWaitingRoom = vi.hoisted(() => vi.fn())
const listAppointmentsInRange = vi.hoisted(() => vi.fn())
vi.mock('@/repo/appointments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/appointments')>()),
  upcomingAppointments,
  listWaitingRoom,
  listAppointmentsInRange,
}))

const listBookablePractitioners = vi.hoisted(() => vi.fn())
const listStaff = vi.hoisted(() => vi.fn(() => Promise.resolve([])))
vi.mock('@/auth/practitioners', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/practitioners')>()),
  listBookablePractitioners,
  listStaff,
}))

const listWaitingEntries = vi.hoisted(() => vi.fn())
vi.mock('@/repo/waitlist', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/waitlist')>()),
  listWaitingEntries,
}))

const overdueAppointments = vi.hoisted(() => vi.fn())
const appointmentsToConfirm = vi.hoisted(() => vi.fn())
const lostToFollowUpPatients = vi.hoisted(() => vi.fn())
const overdueImmunizationRecalls = vi.hoisted(() => vi.fn())
vi.mock('@/repo/worklist', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/worklist')>()),
  overdueAppointments,
  appointmentsToConfirm,
  lostToFollowUpPatients,
  overdueImmunizationRecalls,
}))

const buildCashQueue = vi.hoisted(() => vi.fn())
const listPatientOutstandingBalances = vi.hoisted(() => vi.fn())
vi.mock('@/repo/cashQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/cashQueue')>()),
  buildCashQueue,
  listPatientOutstandingBalances,
}))

const getInvoiceWithPayments = vi.hoisted(() => vi.fn())
const listRecentInvoices = vi.hoisted(() => vi.fn())
vi.mock('@/repo/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/billing')>()),
  getInvoiceWithPayments,
  listRecentInvoices,
}))

const listActiveLabors = vi.hoisted(() => vi.fn())
vi.mock('@/repo/deliveries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/deliveries')>()),
  listActiveLabors,
}))

const listPendingImagingOrders = vi.hoisted(() => vi.fn())
const listRecentReportedImagingOrders = vi.hoisted(() => vi.fn())
vi.mock('@/repo/imaging', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/imaging')>()),
  listPendingImagingOrders,
  listRecentReportedImagingOrders,
}))

const listStockShelf = vi.hoisted(() => vi.fn())
vi.mock('@/repo/pharmacy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/pharmacy')>()),
  listStockShelf,
}))

const listPrescriptionsPendingDispense = vi.hoisted(() => vi.fn())
vi.mock('@/repo/prescriptionDispensing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/prescriptionDispensing')>()),
  listPrescriptionsPendingDispense,
}))

const listActivePrescriptions = vi.hoisted(() => vi.fn())
vi.mock('@/repo/prescriptions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/prescriptions')>()),
  listActivePrescriptions,
}))

const listDraftReports = vi.hoisted(() => vi.fn())
const listFinalReports = vi.hoisted(() => vi.fn())
const countDraftReports = vi.hoisted(() => vi.fn())
vi.mock('@/repo/reports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/reports')>()),
  listDraftReports,
  listFinalReports,
  countDraftReports,
}))

const queryAccessLog = vi.hoisted(() => vi.fn())
vi.mock('@/repo/accessLog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/accessLog')>()),
  queryAccessLog,
}))

const listTelemetry = vi.hoisted(() => vi.fn())
vi.mock('@/telemetry/summary', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/telemetry/summary')>()),
  listTelemetry,
}))

const readRecentFailures = vi.hoisted(() => vi.fn())
vi.mock('@/telemetry/install', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/telemetry/install')>()),
  readRecentFailures,
}))

const fetchEstablishmentTelemetry = vi.hoisted(() => vi.fn())
vi.mock('@/sync/telemetryPush', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/telemetryPush')>()),
  fetchEstablishmentTelemetry,
}))

import { TodayAppointments } from './TodayAppointments'
import { WorklistPanel } from './WorklistPanel'
import { AgendaView } from '../agenda/AgendaView'
import { WaitingRoomPanel } from '../agenda/WaitingRoomPanel'
import { WaitlistPanel } from '../agenda/WaitlistPanel'
import { CashQueuePanel } from '../billing/CashQueuePanel'
import { InvoiceDetail } from '../billing/InvoiceDetail'
import { InvoiceList } from '../billing/InvoiceList'
import { LabourWardBoard } from '../delivery/LabourWardBoard'
import { ImagingScreen } from '../screens/ImagingScreen'
import { PharmacyScreen } from '../screens/PharmacyScreen'
import { PrescriptionScreen } from '../screens/PrescriptionScreen'
import { ReportsScreen } from '../screens/ReportsScreen'
import { AuditPanel } from '../settings/AuditPanel'
import { StabilityPanel } from '../settings/StabilityPanel'
import { foundPatients } from '@/test/foundPatients'

/**
 * A runtime whose SECONDARY reads answer (site singleton, patients, unavailability rows), so the
 * failure each case injects is the one under test, not a missing stub.
 */
const rt = {
  db: {
    singletons: { get: () => Promise.resolve(undefined) },
    practitionerUnavailabilities: {
      where: () => ({ equals: () => ({ toArray: () => Promise.resolve([]) }) }),
    },
  },
  repos: {
    patients: { get: () => Promise.resolve(undefined) },
    visitMotives: { listActive: () => Promise.resolve([]) },
  },
  patientIndex: {
    remindersExcludedIds: () => new Set<string>(),
    search: () => foundPatients(),
    all: () => [],
  },
} as unknown as AppRuntime
const session = {
  user: { role: 'ItAdmin', id: 'u1', username: 'admin', name: 'Administrator' },
  ctx: { role: 'ItAdmin', userId: 'u1', siteId: 's1', deviceId: 'd1' },
  permissionOverrides: undefined,
} as unknown as Session
const site = { siteId: 's1', name: 'CSCOM', codePrefix: 'CSK' } as unknown as SiteSingleton
const nav = { dispatch: vi.fn() } as unknown as ModuleNav
const screenProps = { rt, site, session, storage: null, nav, intent: null }

const unreadable = () => new Error('unreadable')

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('worklists and screens — a read failure must not look empty (#67)', () => {
  it('TodayAppointments', async () => {
    listAppointmentsInRange.mockRejectedValue(unreadable())
    upcomingAppointments.mockResolvedValue([])
    render(
      <TodayAppointments
        rt={rt}
        practitionerNames={new Map()}
        sitePrograms={undefined}
        onOpenPatient={vi.fn()}
        onStartAppointment={vi.fn()}
      />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(S.errors.generic)
    expect(screen.queryByText(S.dashboard.noToday)).toBeNull()
  })

  it('WaitingRoomPanel', async () => {
    listWaitingRoom.mockRejectedValue(unreadable())
    render(
      <WaitingRoomPanel
        rt={rt}
        practitionerNames={new Map()}
        currentUserId="u1"
        onOpenPatient={vi.fn()}
        onStart={vi.fn()}
      />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(S.errors.generic)
    expect(screen.queryByText(S.waitingRoom.empty)).toBeNull()
  })

  it('WaitlistPanel', async () => {
    listWaitingEntries.mockRejectedValue(unreadable())
    render(<WaitlistPanel rt={rt} session={session} practitioners={[]} onChanged={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.errors.generic)
    expect(screen.queryByText(S.waitlist.empty)).toBeNull()
  })

  it('WorklistPanel', async () => {
    overdueAppointments.mockRejectedValue(unreadable())
    appointmentsToConfirm.mockResolvedValue([])
    lostToFollowUpPatients.mockResolvedValue([])
    overdueImmunizationRecalls.mockResolvedValue([])
    render(
      <WorklistPanel
        rt={rt}
        session={session}
        agenda
        billing={false}
        recallsBySms={false}
        onOpenPatient={vi.fn()}
      />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(S.errors.generic)
    // "Nothing to follow up" on the home screen is the false empty here.
    expect(screen.queryByText(S.worklist.empty)).toBeNull()
  })

  it('AgendaView', async () => {
    listAppointmentsInRange.mockRejectedValue(unreadable())
    listBookablePractitioners.mockResolvedValue([])
    render(<AgendaView rt={rt} session={session} onOpenPatient={vi.fn()} onStartAppointment={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.errors.generic)
    // An unread week must not offer its free-looking slots for booking: those are the empty copy of
    // a calendar, and a booking there would land on top of appointments nobody could see. The one
    // button left with that name is the toolbar's; the grid would add one per column.
    expect(screen.getAllByRole('button', { name: S.agenda.bookNew })).toHaveLength(1)
  })

  it('CashQueuePanel', async () => {
    buildCashQueue.mockRejectedValue(unreadable())
    render(<CashQueuePanel rt={rt} session={session} site={site} onOpenInvoice={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.billing.cashQueueLoadError)
    expect(screen.queryByText(S.billing.cashQueueHint)).toBeNull()
  })

  it('InvoiceDetail', async () => {
    getInvoiceWithPayments.mockRejectedValue(unreadable())
    render(<InvoiceDetail rt={rt} session={session} site={site} invoiceId="inv-1" onBack={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.billing.errGeneric)
    // "Invoice not found" would tell the cashier it was deleted, when it could not be read.
    expect(screen.queryByText(S.billing.invoiceNotFound)).toBeNull()
  })

  it('InvoiceList', async () => {
    listRecentInvoices.mockRejectedValue(unreadable())
    buildCashQueue.mockResolvedValue([])
    listPatientOutstandingBalances.mockResolvedValue([])
    render(
      <InvoiceList
        rt={rt}
        session={session}
        site={site}
        onOpen={vi.fn()}
        onNew={vi.fn()}
        onOpenTariffs={vi.fn()}
        onOpenClosing={vi.fn()}
        onOpenFinancial={vi.fn()}
        onOpenBordereaux={vi.fn()}
      />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(S.errors.generic)
    // The alert and "no invoice yet" must not render together.
    expect(screen.queryByText(S.billing.empty)).toBeNull()
  })

  it('LabourWardBoard', async () => {
    listActiveLabors.mockRejectedValue(unreadable())
    render(<LabourWardBoard rt={rt} session={session} onOpenPatient={vi.fn()} onBack={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.errors.generic)
    expect(screen.queryByText(S.delivery.wardEmpty)).toBeNull()
  })

  it('ImagingScreen', async () => {
    listPendingImagingOrders.mockRejectedValue(unreadable())
    listRecentReportedImagingOrders.mockResolvedValue([])
    render(<ImagingScreen {...screenProps} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.errors.generic)
    expect(screen.queryByText(S.imaging.pendingEmpty)).toBeNull()
  })

  it('PharmacyScreen', async () => {
    listStockShelf.mockRejectedValue(unreadable())
    listPrescriptionsPendingDispense.mockResolvedValue([])
    render(<PharmacyScreen {...screenProps} />)
    // Both queues read from the one load, so both say it failed.
    const alerts = await screen.findAllByRole('alert')
    expect(alerts).toHaveLength(2)
    for (const alert of alerts) expect(alert).toHaveTextContent(S.errors.generic)
    expect(screen.queryByText(S.pharmacy.pendingEmpty)).toBeNull()
    expect(screen.queryByText(S.pharmacy.empty)).toBeNull()
  })

  it('PrescriptionScreen', async () => {
    listActivePrescriptions.mockRejectedValue(unreadable())
    render(<PrescriptionScreen {...screenProps} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.errors.generic)
    expect(screen.queryByText(S.prescription.activeEmpty)).toBeNull()
  })

  it('ReportsScreen', async () => {
    listDraftReports.mockRejectedValue(unreadable())
    listFinalReports.mockResolvedValue([])
    countDraftReports.mockResolvedValue(0)
    render(<ReportsScreen {...screenProps} />)
    const alerts = await screen.findAllByRole('alert')
    expect(alerts).toHaveLength(2)
    for (const alert of alerts) expect(alert).toHaveTextContent(S.common.listLoadFailed)
    expect(screen.queryByText(S.reports.worklistEmpty)).toBeNull()
    expect(screen.queryByText(S.reports.worklistNoDrafts)).toBeNull()
  })

  it('AuditPanel', async () => {
    queryAccessLog.mockRejectedValue(unreadable())
    render(<AuditPanel rt={rt} session={session} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.settings.auditLoadError)
    // "Nobody opened the record" is evidence of absence the log never gathered.
    expect(screen.queryByText(S.settings.auditEmpty)).toBeNull()
  })

  it('StabilityPanel', async () => {
    listTelemetry.mockRejectedValue(unreadable())
    readRecentFailures.mockResolvedValue([])
    fetchEstablishmentTelemetry.mockResolvedValue([])
    render(<StabilityPanel rt={rt} siteId="site-1" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.stability.loadError)
    expect(screen.queryByText(S.stability.empty)).toBeNull()
  })
})
