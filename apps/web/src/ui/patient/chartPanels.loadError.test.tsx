// @vitest-environment jsdom
/**
 * Chart-panel read honesty: a failed IndexedDB/decrypt must surface as `role="alert"`, never
 * as an empty state. One case per chart component that reads through `useLoadable` —
 * PatientProblemsPanel and PatientHistoryPanel keep their own, older files. The contract itself
 * (stale reads, retry, same-render reset) is pinned against the hook in `ui/useLoadable.test.tsx`;
 * this file proves every panel is actually wired to it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Invoice, Patient, Pregnancy } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'

const listPatientInvoices = vi.hoisted(() => vi.fn())
const listInvoicePayments = vi.hoisted(() => vi.fn())
vi.mock('@/repo/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/billing')>()),
  listPatientInvoices,
  listInvoicePayments,
}))

const listPatientAllergies = vi.hoisted(() => vi.fn())
vi.mock('@/repo/allergies', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/allergies')>()),
  listPatientAllergies,
}))

const listPatientPrescriptions = vi.hoisted(() => vi.fn())
vi.mock('@/repo/prescriptions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/prescriptions')>()),
  listPatientPrescriptions,
}))

const listPatientReports = vi.hoisted(() => vi.fn())
vi.mock('@/repo/reports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/reports')>()),
  listPatientReports,
}))

const listPatientCertificates = vi.hoisted(() => vi.fn())
vi.mock('@/repo/certificates', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/certificates')>()),
  listPatientCertificates,
}))

const buildUnifiedClinicalTimeline = vi.hoisted(() => vi.fn())
vi.mock('@/repo/unifiedClinicalTimeline', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/unifiedClinicalTimeline')>()),
  buildUnifiedClinicalTimeline,
}))

const listPatientImmunizations = vi.hoisted(() => vi.fn())
vi.mock('@/repo/immunizations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/immunizations')>()),
  listPatientImmunizations,
}))

const listPatientProcedures = vi.hoisted(() => vi.fn())
vi.mock('@/repo/procedures', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/procedures')>()),
  listPatientProcedures,
}))

const listPatientConsents = vi.hoisted(() => vi.fn())
vi.mock('@/repo/consent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/consent')>()),
  listPatientConsents,
}))

const listPatientDeliveries = vi.hoisted(() => vi.fn())
vi.mock('@/repo/deliveries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/deliveries')>()),
  listPatientDeliveries,
}))

const listEnrollments = vi.hoisted(() => vi.fn())
vi.mock('@/repo/programs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/programs')>()),
  listEnrollments,
}))

const getCurrentPregnancy = vi.hoisted(() => vi.fn())
const listPregnancies = vi.hoisted(() => vi.fn())
vi.mock('@/repo/pregnancy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/pregnancy')>()),
  getCurrentPregnancy,
  listPregnancies,
}))

const listPatientImagingOrders = vi.hoisted(() => vi.fn())
vi.mock('@/repo/imaging', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/imaging')>()),
  listPatientImagingOrders,
}))

const latestPatientVitals = vi.hoisted(() => vi.fn())
const countFinishedEncounters = vi.hoisted(() => vi.fn())
vi.mock('@/repo/patientSummary', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/patientSummary')>()),
  latestPatientVitals,
  countFinishedEncounters,
}))

const listEncounters = vi.hoisted(() => vi.fn())
const patientObservations = vi.hoisted(() => vi.fn())
const pregnancyObservations = vi.hoisted(() => vi.fn())
vi.mock('@/repo/clinical', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/clinical')>()),
  listEncounters,
  patientObservations,
  pregnancyObservations,
}))

import { PatientBillingPanel } from './PatientBillingPanel'
import { PatientAllergiesPanel } from './PatientAllergiesPanel'
import { PatientPrescriptionsPanel } from './PatientPrescriptionsPanel'
import { PatientReportsPanel } from '@/ui/reports/PatientReportsPanel'
import { PatientCertificatesPanel } from '@/ui/patient/PatientCertificatesPanel'
import { ClinicalTimeline } from './ClinicalTimeline'
import { AttachmentsPanel } from '@/ui/attachments/AttachmentsPanel'
import { PatientImmunizationsPanel } from './PatientImmunizationsPanel'
import { PatientProceduresPanel } from './PatientProceduresPanel'
import { ConsentSection } from './ConsentSection'
import { PatientDeliveriesPanel } from './PatientDeliveriesPanel'
import { PatientFamilyPanel } from './PatientFamilyPanel'
import { PatientHouseholdPanel } from './PatientHouseholdPanel'
import { PathwaySection } from './PathwaySection'
import { PregnancySection } from './PregnancySection'
import { PatientImagingPanel } from './PatientImagingPanel'
import { PatientSummaryBanner } from './PatientSummaryBanner'
import { PatientTrendsPanel } from './PatientTrendsPanel'
import { PregnancyFlowsheetPanel } from './PregnancyFlowsheetPanel'
import { LongitudinalView } from './LongitudinalView'

const rt = { db: {}, repos: {} } as unknown as AppRuntime
const session = {
  user: { role: 'Physician', id: 'u1', username: 'doc', name: 'Dr' },
  ctx: { role: 'Physician', userId: 'u1', siteId: 's1', deviceId: 'd1' },
  permissionOverrides: undefined,
} as unknown as Session
const site = { id: 's1' } as unknown as SiteSingleton
const patient = {
  id: 'p1',
  family: 'Traoré',
  given: ['A'],
  gender: 'female',
  birthDate: '2025-01-01',
} as unknown as Patient

/** A runtime whose patient re-read fails — the one read the family and household panels depend on. */
function rtWithUnreadablePatient(): AppRuntime {
  return {
    db: {},
    repos: { patients: { get: vi.fn().mockRejectedValue(new Error('unreadable')) } },
    patientIndex: {},
  } as unknown as AppRuntime
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('patient chart panels — read failure must not look empty (#30)', () => {
  it('PatientBillingPanel', async () => {
    listPatientInvoices.mockRejectedValue(new Error('unreadable'))
    render(<PatientBillingPanel rt={rt} patientId="p1" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    expect(screen.queryByText(S.patient.billingEmpty)).toBeNull()
  })

  it('PatientAllergiesPanel', async () => {
    listPatientAllergies.mockRejectedValue(new Error('unreadable'))
    render(<PatientAllergiesPanel rt={rt} session={session} patientId="p1" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    expect(screen.queryByText(S.allergy.empty)).toBeNull()
  })

  it('PatientPrescriptionsPanel', async () => {
    listPatientPrescriptions.mockRejectedValue(new Error('unreadable'))
    render(<PatientPrescriptionsPanel rt={rt} patientId="p1" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    expect(screen.queryByText(S.patient.prescriptionsEmpty)).toBeNull()
  })

  it('PatientReportsPanel', async () => {
    listPatientReports.mockRejectedValue(new Error('unreadable'))
    render(
      <PatientReportsPanel
        rt={rt}
        site={site}
        session={session}
        patientId="p1"
        onOpenEncounter={() => {}}
      />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    expect(screen.queryByText(S.reports.nonePatient)).toBeNull()
  })

  it('PatientCertificatesPanel', async () => {
    listPatientCertificates.mockRejectedValue(new Error('unreadable'))
    render(<PatientCertificatesPanel rt={rt} site={site} session={session} patient={patient} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    expect(screen.queryByText(S.certificates.none)).toBeNull()
  })

  it('ClinicalTimeline', async () => {
    buildUnifiedClinicalTimeline.mockRejectedValue(new Error('unreadable'))
    render(
      <ClinicalTimeline
        rt={rt}
        session={{ user: { role: 'Physician' }, permissionOverrides: null } as never}
        patient={patient}
        onOpenEncounter={() => {}}
      />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
  })

  it('AttachmentsPanel', async () => {
    const listAttachments = vi.fn().mockRejectedValue(new Error('unreadable'))
    render(
      <AttachmentsPanel rt={rt} session={session} patientId="p1" listAttachments={listAttachments} />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    expect(screen.queryByText(S.attachments.empty)).toBeNull()
  })

  it('PatientImmunizationsPanel', async () => {
    listPatientImmunizations.mockRejectedValue(new Error('unreadable'))
    render(<PatientImmunizationsPanel rt={rt} session={session} patient={patient} asOf="2026-01-01" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    expect(screen.queryByText(S.immunization.empty)).toBeNull()
  })

  it('PatientProceduresPanel', async () => {
    listPatientProcedures.mockRejectedValue(new Error('unreadable'))
    render(<PatientProceduresPanel rt={rt} session={session} patientId="p1" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    expect(screen.queryByText(S.procedures.empty)).toBeNull()
  })

  it('ConsentSection', async () => {
    listPatientConsents.mockRejectedValue(new Error('unreadable'))
    render(<ConsentSection rt={rt} session={session} patient={patient} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.consent.loadError)
    // "Not recorded" on every purpose is exactly the false empty a failed read must not produce.
    expect(screen.queryByText(S.consent.stateNone)).toBeNull()
  })

  it('PatientDeliveriesPanel', async () => {
    listPatientDeliveries.mockRejectedValue(new Error('unreadable'))
    render(<PatientDeliveriesPanel rt={rt} session={session} patient={patient} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    expect(screen.queryByText(S.delivery.empty)).toBeNull()
  })

  it('PatientFamilyPanel', async () => {
    render(
      <PatientFamilyPanel
        rt={rtWithUnreadablePatient()}
        session={session}
        patient={patient}
        onOpenPatient={() => {}}
      />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    expect(screen.queryByText(S.patient.noMother)).toBeNull()
    expect(screen.queryByText(S.patient.noChildren)).toBeNull()
  })

  it('PatientHouseholdPanel', async () => {
    render(
      <PatientHouseholdPanel
        rt={rtWithUnreadablePatient()}
        session={session}
        patient={patient}
        onOpenPatient={() => {}}
      />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    expect(screen.queryByText(S.patient.noHousehold)).toBeNull()
  })

  it('PathwaySection', async () => {
    listEnrollments.mockRejectedValue(new Error('unreadable'))
    render(<PathwaySection rt={rt} session={session} patientId="p1" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    expect(screen.queryByText(S.pathway.none)).toBeNull()
  })

  it('PregnancySection', async () => {
    getCurrentPregnancy.mockRejectedValue(new Error('unreadable'))
    listPregnancies.mockResolvedValue([])
    // `loadSite` reads the singleton table: answer it, so the failure under test is the pregnancy read.
    const rtWithSite = {
      db: { singletons: { get: () => Promise.resolve(undefined) } },
      repos: {},
    } as unknown as AppRuntime
    render(
      <PregnancySection rt={rtWithSite} session={session} patient={patient} onOpenEncounter={vi.fn()} />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    // "No ongoing pregnancy" — with its "open a pregnancy" button — is the false empty here.
    expect(screen.queryByText(S.pregnancy.none)).toBeNull()
  })

  it('PatientImagingPanel', async () => {
    listPatientImagingOrders.mockRejectedValue(new Error('unreadable'))
    render(<PatientImagingPanel rt={rt} session={session} patientId="p1" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    expect(screen.queryByText(S.patient.imagingEmpty)).toBeNull()
  })

  it('PatientSummaryBanner', async () => {
    latestPatientVitals.mockRejectedValue(new Error('unreadable'))
    countFinishedEncounters.mockResolvedValue(0)
    render(<PatientSummaryBanner rt={rt} patient={patient} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.summary.loadFailed)
    // "Vitals not recorded" on the chart's most visible card is the false empty here.
    expect(screen.queryByText(S.summary.noVitals)).toBeNull()
  })

  it('PatientTrendsPanel', async () => {
    listEncounters.mockResolvedValue([])
    patientObservations.mockRejectedValue(new Error('unreadable'))
    render(
      <PatientTrendsPanel
        rt={rt}
        session={{ user: { role: 'Physician' }, permissionOverrides: null } as never}
        patient={patient}
      />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
  })

  it('PregnancyFlowsheetPanel and LongitudinalView (usePregnancyFlowsheet)', async () => {
    const pregnancy = { id: 'preg-1', patientId: 'p1' } as unknown as Pregnancy
    listEncounters.mockRejectedValue(new Error('unreadable'))
    pregnancyObservations.mockResolvedValue([])
    render(
      <>
        <PregnancyFlowsheetPanel
          rt={rt}
          session={{ user: { role: 'Physician' }, permissionOverrides: null } as never}
          pregnancy={pregnancy}
        />
        <LongitudinalView
          rt={rt}
          session={{ user: { role: 'Physician' }, permissionOverrides: null } as never}
          pregnancy={pregnancy}
        />
      </>,
    )
    const alerts = await screen.findAllByRole('alert')
    expect(alerts).toHaveLength(2)
    for (const alert of alerts) expect(alert).toHaveTextContent(S.common.listLoadFailed)
  })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function invoice(id: string, readableId: string): Invoice {
  return {
    id,
    readableId,
    status: 'issued',
    issuedAt: '2026-01-01T00:00:00.000Z',
    lines: [],
  } as unknown as Invoice
}

describe('PatientBillingPanel — a slow read for the previous patient (#30)', () => {
  it("shows patient B's invoices, never A's, when A's read settles AFTER B's", async () => {
    const readA = deferred<Invoice[]>()
    const readB = deferred<Invoice[]>()
    listPatientInvoices.mockImplementation((_db: unknown, _repos: unknown, patientId: string) =>
      patientId === 'A' ? readA.promise : readB.promise,
    )
    listInvoicePayments.mockResolvedValue([])
    // The register writes each invoice by its number under a "Facture" column.
    const invoiceA = 'A-001'
    const invoiceB = 'B-001'

    const { rerender } = render(<PatientBillingPanel rt={rt} patientId="A" />)
    // The chart moves to patient B while A's read is still in flight.
    rerender(<PatientBillingPanel rt={rt} patientId="B" />)

    await act(async () => {
      readB.resolve([invoice('inv-b', 'B-001')])
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(screen.getByText(invoiceB)).toBeInTheDocument()

    await act(async () => {
      readA.resolve([invoice('inv-a', 'A-001')])
      await new Promise((r) => setTimeout(r, 0))
    })
    // A's invoice under B's chart is a wrong-patient disclosure, not a cosmetic glitch.
    expect(screen.queryByText(invoiceA)).toBeNull()
    expect(screen.getByText(invoiceB)).toBeInTheDocument()
  })
})
