// @vitest-environment jsdom
/**
 * Main user paths on the clinical screens. Each case is a real queue with a named patient — not a
 * snapshot.
 *
 * Sabotage: drop `a.status !== 'cancelled'` in AgendaView.load — the cancelled-slot case goes
 * red because Keita appears next to the booked Diallo. Skip `window.confirm` in PrescriptionScreen
 * cancel — the refuse-confirm case still calls `cancelPrescription`. Skip confirm on Revise —
 * the revise case never opens the form. Drop `canIssuePrescription` on the Issue button — the
 * catalog-and-issue case writes with an empty dosage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S, fmt } from '@/i18n'
import { canonicalJson, sha256Hex } from '@/core/keyvault'
import { signablePrescription } from '@/repo/prescriptions'
import { todayLocalIso } from '@/core/clock'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { ModuleNav } from '@/ui/modules/contract'
import type {
  Appointment,
  ImagingOrder,
  Patient,
  Prescription,
  StockItem,
} from '@kenelafia/domain/entities'

const listAppointmentsInRange = vi.hoisted(() => vi.fn())
vi.mock('@/repo/appointments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/appointments')>()),
  listAppointmentsInRange,
}))

const listBookablePractitioners = vi.hoisted(() => vi.fn())
const listStaff = vi.hoisted(() => vi.fn(() => Promise.resolve([])))
vi.mock('@/auth/practitioners', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/practitioners')>()),
  listBookablePractitioners,
  listStaff,
}))

const listActivePrescriptions = vi.hoisted(() => vi.fn())
const listPatientCurrentPrescriptions = vi.hoisted(() => vi.fn())
const listPatientOngoingLines = vi.hoisted(() => vi.fn())
const cancelPrescription = vi.hoisted(() => vi.fn())
const prescribe = vi.hoisted(() => vi.fn())
const revisePrescription = vi.hoisted(() => vi.fn())
vi.mock('@/repo/prescriptions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/prescriptions')>()),
  listActivePrescriptions,
  listPatientCurrentPrescriptions,
  listPatientOngoingLines,
  cancelPrescription,
  prescribe,
  revisePrescription,
}))

const listActivePatientMedicationStatements = vi.hoisted(() => vi.fn())
vi.mock('@/repo/medicationStatements', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/medicationStatements')>()),
  listActivePatientMedicationStatements,
}))

const listActivePatientAllergies = vi.hoisted(() => vi.fn())
vi.mock('@/repo/allergies', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/allergies')>()),
  listActivePatientAllergies,
}))
vi.mock('@/repo/clinical', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/clinical')>()),
  lastKnownWeightKg: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/repo/pregnancy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/pregnancy')>()),
  getCurrentPregnancy: vi.fn().mockResolvedValue(undefined),
}))

const listPendingImagingOrders = vi.hoisted(() => vi.fn())
const listRecentReportedImagingOrders = vi.hoisted(() => vi.fn())
const markImagesAcquired = vi.hoisted(() => vi.fn())
const cancelImagingOrder = vi.hoisted(() => vi.fn())
const orderImaging = vi.hoisted(() => vi.fn())
const recordImagingReport = vi.hoisted(() => vi.fn())
vi.mock('@/repo/imaging', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/imaging')>()),
  listPendingImagingOrders,
  listRecentReportedImagingOrders,
  markImagesAcquired,
  cancelImagingOrder,
  orderImaging,
  recordImagingReport,
}))

vi.mock('@/ui/attachments/AttachmentsPanel', () => ({ AttachmentsPanel: () => null }))

const listStockShelf = vi.hoisted(() => vi.fn())
const recallBatch = vi.hoisted(() => vi.fn())
vi.mock('@/repo/pharmacy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/pharmacy')>()),
  listStockShelf,
  recallBatch,
}))

const listPrescriptionsPendingDispense = vi.hoisted(() => vi.fn())
vi.mock('@/repo/prescriptionDispensing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/prescriptionDispensing')>()),
  listPrescriptionsPendingDispense,
}))

import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import { AgendaView } from '@/ui/agenda/AgendaView'
import { ImagingScreen } from './ImagingScreen'
import { PharmacyScreen } from './PharmacyScreen'
import { PrescriptionScreen } from './PrescriptionScreen'
import { foundPatients } from '@/test/foundPatients'

const keita: Patient = {
  id: 'p-keita',
  family: 'Keita',
  given: ['Aminata'],
  birthDate: '1990-05-15',
} as Patient
const diallo: Patient = {
  id: 'p-diallo',
  family: 'Diallo',
  given: ['Fatou'],
  birthDate: '1988-03-02',
} as Patient
/** A duplicate of Keita's record, absorbed by it: the rows noted there still name it. */
const absorbed: Patient = {
  ...keita,
  id: 'p-absorbed',
  deletedAt: '2026-10-01T08:00:00.000Z',
  mergedInto: keita.id,
}
const patientsById: Record<string, Patient> = {
  [keita.id]: keita,
  [diallo.id]: diallo,
  [absorbed.id]: absorbed,
}
/** What the repository answers: nothing for a record that was absorbed. */
const livePatient = (id: string) =>
  Promise.resolve(patientsById[id]?.deletedAt == null ? patientsById[id] : undefined)

/** Past prescriptions a renewal starts from. */
const prescriptionsById = new Map<string, Prescription>()

/** The prescription templates the prescriber may start from. */
const templates = [
  {
    id: 'tpl-1',
    kind: 'PrescriptionTemplate',
    name: 'Paludisme simple',
    ownerId: 'u1',
    shared: false,
    active: true,
    lines: [
      { label: 'Artéméther-luméfantrine 20/120 mg', dosage: '4 cp matin et soir', durationDays: 3 },
    ],
  },
]

const rt = {
  db: {
    singletons: { get: () => Promise.resolve(undefined) },
    patients: { get: (id: string) => Promise.resolve(patientsById[id]) },
    practitionerUnavailabilities: {
      where: () => ({ equals: () => ({ toArray: () => Promise.resolve([]) }) }),
    },
  },
  repos: {
    patients: {
      get: livePatient,
      getIncludingDeleted: (id: string) => Promise.resolve(patientsById[id]),
    },
    users: { get: () => Promise.resolve({ name: 'Dr Test' }) },
    prescriptions: { get: (id: string) => Promise.resolve(prescriptionsById.get(id)) },
    prescriptionTemplates: { listActive: () => Promise.resolve(templates) },
    visitMotives: { listActive: () => Promise.resolve([]) },
  },
  patientIndex: {
    remindersExcludedIds: () => new Set<string>(),
    search: () => foundPatients(keita),
    all: () => [keita],
  },
} as unknown as AppRuntime

const session = {
  user: { role: 'Physician', id: 'u1', username: 'doc', name: 'Dr Test' },
  ctx: { role: 'Physician', userId: 'u1', siteId: 's1', deviceId: 'd1' },
  permissionOverrides: undefined,
} as unknown as Session

const site = {
  siteId: 's1',
  name: 'Cabinet',
  codePrefix: 'CAB',
  enabledPrograms: undefined,
} as unknown as SiteSingleton

const nav = { dispatch: vi.fn() } as unknown as ModuleNav
const screenProps = { rt, site, session, storage: null, nav, intent: null }

const rxLine = { label: 'Paracetamol 500 mg', dosage: '1 cp x3', quantity: 10 }

function rxFor(patientId: string): Prescription {
  return {
    id: `rx-${patientId}`,
    kind: 'Prescription',
    patientId,
    prescriberId: 'u1',
    prescribedAt: '2026-10-04T08:00:00.000Z',
    status: 'active',
    lines: [rxLine],
  } as Prescription
}

/** An active prescription whose seal verifies — the only kind the board lets a prescriber revise. */
async function sealedRxFor(patientId: string): Promise<Prescription> {
  const base = rxFor(patientId)
  return {
    ...base,
    seal: {
      signatoryId: 'u1',
      signatoryName: 'Dr Test',
      signatoryRole: 'Physician',
      signedAt: base.prescribedAt,
      contentHash: await sha256Hex(canonicalJson(signablePrescription(base))),
    },
  }
}

function imgOrder(patientId: string, over: Partial<ImagingOrder> = {}): ImagingOrder {
  return {
    id: `img-${patientId}`,
    kind: 'ImagingOrder',
    patientId,
    orderedAt: '2026-10-04T08:00:00.000Z',
    status: 'requested',
    modality: 'ultrasound',
    indication: 'Douleur',
    ...over,
  } as ImagingOrder
}

function booked(patientId: string, start: string, over: Partial<Appointment> = {}): Appointment {
  return {
    id: `a-${patientId}`,
    kind: 'Appointment',
    patientId,
    practitionerId: 'doc-1',
    programId: 'general-medicine',
    scheduledStart: start,
    scheduledEnd: start.replace('09:00', '09:30'),
    status: 'booked',
    ...over,
  } as Appointment
}

beforeEach(() => {
  listActivePatientAllergies.mockResolvedValue([])
  listPatientCurrentPrescriptions.mockResolvedValue([])
  listPatientOngoingLines.mockResolvedValue([])
  listActivePatientMedicationStatements.mockResolvedValue([])
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('clinical screens — main path (#74)', () => {
  it('AgendaView paints the booked slot of the current week and hides a cancelled one', async () => {
    const today = todayLocalIso()
    listAppointmentsInRange.mockResolvedValue([
      booked(diallo.id, `${today}T09:00:00`),
      booked(keita.id, `${today}T10:00:00`, { status: 'cancelled', id: 'a-cancelled' }),
    ])
    listBookablePractitioners.mockResolvedValue([{ id: 'doc-1', name: 'Dr Test' }])
    render(<AgendaView rt={rt} session={session} onOpenPatient={vi.fn()} onStartAppointment={vi.fn()} />)
    expect(await screen.findByText('Diallo Fatou')).toBeInTheDocument()
    expect(screen.queryByText('Keita Aminata')).toBeNull()
    expect(screen.queryByText(S.errors.generic)).toBeNull()
  })

  it('PrescriptionScreen lists the active prescription and opens the chart from it', async () => {
    const rx: Prescription = {
      id: 'rx-1',
      kind: 'Prescription',
      patientId: keita.id,
      prescriberId: 'u1',
      prescribedAt: '2026-10-04T08:00:00.000Z',
      status: 'active',
      lines: [rxLine],
    } as Prescription
    listActivePrescriptions.mockResolvedValue([rx])
    render(<PrescriptionScreen {...screenProps} />)
    expect(await screen.findByRole('heading', { name: S.prescription.title })).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: /Keita Aminata/ }))
    expect(nav.dispatch).toHaveBeenCalledWith({ kind: 'open-patient', patientId: keita.id })
    expect(screen.queryByText(S.prescription.activeEmpty)).toBeNull()
  })

  it('ImagingScreen lists a pending exam', async () => {
    const order: ImagingOrder = {
      id: 'img-1',
      kind: 'ImagingOrder',
      patientId: keita.id,
      orderedAt: '2026-10-04T08:00:00.000Z',
      status: 'requested',
      modality: 'ultrasound',
      indication: 'Douleur',
    } as ImagingOrder
    listPendingImagingOrders.mockResolvedValue([order])
    listRecentReportedImagingOrders.mockResolvedValue([])
    render(<ImagingScreen {...screenProps} />)
    expect(await screen.findByRole('button', { name: /Keita Aminata/ })).toBeInTheDocument()
    expect(screen.queryByText(S.imaging.pendingEmpty)).toBeNull()
  })

  it('PharmacyScreen shows on-hand stock and a waiting dispense', async () => {
    const item: StockItem = {
      id: 'st-1',
      kind: 'StockItem',
      label: 'Amoxicilline 500 mg',
      unit: 'cp',
      quantityOnHand: 40,
    } as StockItem
    const rx: Prescription = {
      id: 'rx-disp',
      kind: 'Prescription',
      patientId: diallo.id,
      prescribedAt: '2026-10-04T08:00:00.000Z',
      status: 'active',
      lines: [rxLine],
    } as Prescription
    listStockShelf.mockResolvedValue([{ item, batches: [] }])
    listPrescriptionsPendingDispense.mockResolvedValue([rx])
    render(<PharmacyScreen {...screenProps} />)
    expect(await screen.findByText('Amoxicilline 500 mg')).toBeInTheDocument()
    expect(await screen.findByText(/Diallo Fatou/)).toBeInTheDocument()
    expect(screen.queryByText(S.pharmacy.empty)).toBeNull()
    expect(screen.queryByText(S.pharmacy.pendingEmpty)).toBeNull()
    // This prescription carries no seal: it is shown, flagged, and offers nothing to dispense.
    expect(screen.getByText(S.prescription.sealBroken)).toBeInTheDocument()
    expect(screen.getByText(S.pharmacy.sealBrokenNoDispense)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.pharmacy.dispenseFromRx })).toBeNull()
  })

  it('names the patient of a prescription noted on a record merged since', async () => {
    listStockShelf.mockResolvedValue([])
    listPrescriptionsPendingDispense.mockResolvedValue([rxFor(absorbed.id)])
    render(<PharmacyScreen {...screenProps} />)
    expect(await screen.findByText(/Keita Aminata/)).toBeInTheDocument()
  })

  it('names the patients who received a recalled lot, waiting for nothing today', async () => {
    const item = {
      id: 'st-1',
      kind: 'StockItem',
      label: 'Amoxicilline 500 mg',
      unit: 'cp',
      quantityOnHand: 40,
    } as StockItem
    listStockShelf.mockResolvedValue([
      { item, batches: [{ batchNumber: 'LOT-7', quantity: 40, expiryDate: '2030-01-01' }] },
    ])
    listPrescriptionsPendingDispense.mockResolvedValue([])
    recallBatch.mockResolvedValue([
      { movementId: 'mv-1', patientId: diallo.id, at: '2026-10-04T08:00:00.000Z', quantity: 10 },
      { movementId: 'mv-2', patientId: absorbed.id, at: '2026-10-03T08:00:00.000Z', quantity: 5 },
    ])
    render(<PharmacyScreen {...screenProps} />)
    fireEvent.click(await screen.findByRole('button', { name: S.pharmacy.recall }))
    expect(await screen.findByText('Diallo Fatou')).toBeInTheDocument()
    expect(screen.getByText('Keita Aminata')).toBeInTheDocument()
  })

  it('PharmacyScreen counts stock stored in a dose-form code in French words', async () => {
    // Stored as the English code, as the demo shelf and older items hold it.
    const item: StockItem = {
      id: 'st-2',
      kind: 'StockItem',
      label: 'Paracétamol 500 mg',
      form: 'tablet',
      unit: 'tablet',
      quantityOnHand: 120,
    } as StockItem
    listStockShelf.mockResolvedValue([{ item, batches: [] }])
    listPrescriptionsPendingDispense.mockResolvedValue([])
    render(<PharmacyScreen {...screenProps} />)
    expect(await screen.findByText('Paracétamol 500 mg')).toBeInTheDocument()
    expect(screen.getByText('(comprimé)')).toBeInTheDocument()
    expect(screen.getByText(/120\s+comprimé/)).toBeInTheDocument()
    expect(screen.queryByText(/tablet/)).toBeNull()
  })

  it('PharmacyScreen offers the dispense form only for a prescription whose seal verifies', async () => {
    const item: StockItem = {
      id: 'st-1',
      kind: 'StockItem',
      label: 'Amoxicilline 500 mg',
      unit: 'cp',
      quantityOnHand: 40,
    } as StockItem
    const base = { ...rxFor(diallo.id), id: 'rx-sealed' }
    const sealed: Prescription = {
      ...base,
      seal: {
        signatoryId: 'u1',
        signatoryName: 'Dr Test',
        signatoryRole: 'Physician',
        signedAt: base.prescribedAt,
        contentHash: await sha256Hex(canonicalJson(signablePrescription(base))),
      },
    }
    listStockShelf.mockResolvedValue([{ item, batches: [] }])
    listPrescriptionsPendingDispense.mockResolvedValue([sealed])
    render(<PharmacyScreen {...screenProps} />)
    expect(await screen.findByText(S.prescription.sealIntact)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: S.pharmacy.dispenseFromRx })).toBeInTheDocument()
    expect(screen.queryByText(S.pharmacy.sealBrokenNoDispense)).toBeNull()
  })

  it('cancels an active prescription only after confirm', async () => {
    listActivePrescriptions.mockResolvedValue([rxFor(keita.id)])
    cancelPrescription.mockResolvedValue({})
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<PrescriptionScreen {...screenProps} />)
    fireEvent.click(await screen.findByRole('button', { name: S.prescription.cancel }))
    await vi.waitFor(() =>
      expect(cancelPrescription).toHaveBeenCalledWith(rt.db, rt.repos, `rx-${keita.id}`, session.ctx),
    )
    expect(await screen.findByText(S.prescription.cancelled)).toBeInTheDocument()
    confirm.mockRestore()
  })

  it('does not cancel a prescription when confirm is refused', async () => {
    listActivePrescriptions.mockResolvedValue([rxFor(keita.id)])
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<PrescriptionScreen {...screenProps} />)
    fireEvent.click(await screen.findByRole('button', { name: S.prescription.cancel }))
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled())
    expect(cancelPrescription).not.toHaveBeenCalled()
    confirm.mockRestore()
  })

  it('opens a new prescription from intent, adds a catalog line, and issues it', async () => {
    listActivePrescriptions.mockResolvedValue([])
    prescribe.mockResolvedValue({})
    render(
      <PrescriptionScreen {...screenProps} intent={{ kind: 'new-prescription', patientId: keita.id }} />,
    )
    expect(await screen.findByText(/Keita Aminata/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^\+ Paracétamol comprimé 500 mg$/ }))
    fireEvent.change(screen.getByLabelText(S.prescription.dosage), {
      target: { value: '1 cp x3' },
    })
    // Issuing waits for the allergy, weight and pregnancy reads; a click before they land is ignored.
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: S.prescription.issue })).toBeEnabled(),
    )
    fireEvent.click(screen.getByRole('button', { name: S.prescription.issue }))
    await vi.waitFor(() =>
      expect(prescribe).toHaveBeenCalledWith(
        rt.db,
        rt.repos,
        expect.objectContaining({ patientId: keita.id }),
        session.ctx,
        expect.anything(),
      ),
    )
  })

  it('a prescription started from a visit goes back to that visit once issued', async () => {
    listActivePrescriptions.mockResolvedValue([])
    prescribe.mockResolvedValue({})
    const dispatch = vi.mocked(nav.dispatch)
    dispatch.mockClear()
    render(
      <PrescriptionScreen
        {...screenProps}
        intent={{ kind: 'new-prescription', patientId: keita.id, encounterId: 'enc-visit' }}
      />,
    )
    expect(await screen.findByText(/Keita Aminata/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^\+ Paracétamol comprimé 500 mg$/ }))
    fireEvent.change(screen.getByLabelText(S.prescription.dosage), { target: { value: '1 cp x3' } })
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: S.prescription.issue })).toBeEnabled(),
    )
    fireEvent.click(screen.getByRole('button', { name: S.prescription.issue }))
    await vi.waitFor(() =>
      expect(dispatch).toHaveBeenCalledWith({
        kind: 'open-patient',
        patientId: keita.id,
        encounterId: 'enc-visit',
      }),
    )
    expect(prescribe).toHaveBeenCalledWith(
      rt.db,
      rt.repos,
      expect.objectContaining({ patientId: keita.id, encounterId: 'enc-visit' }),
      session.ctx,
      expect.anything(),
    )
  })

  it('a prescription started outside a visit stays on the prescription list once issued', async () => {
    listActivePrescriptions.mockResolvedValue([])
    prescribe.mockResolvedValue({})
    const dispatch = vi.mocked(nav.dispatch)
    dispatch.mockClear()
    render(
      <PrescriptionScreen {...screenProps} intent={{ kind: 'new-prescription', patientId: keita.id }} />,
    )
    expect(await screen.findByText(/Keita Aminata/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^\+ Paracétamol comprimé 500 mg$/ }))
    fireEvent.change(screen.getByLabelText(S.prescription.dosage), { target: { value: '1 cp x3' } })
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: S.prescription.issue })).toBeEnabled(),
    )
    fireEvent.click(screen.getByRole('button', { name: S.prescription.issue }))
    expect(
      await screen.findByText(fmt(S.prescription.issuedFor, { name: 'Keita Aminata' })),
    ).toBeInTheDocument()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('revises an active prescription after confirm, keeping the patient and lines', async () => {
    const original = await sealedRxFor(keita.id)
    listActivePrescriptions.mockResolvedValue([original])
    revisePrescription.mockResolvedValue({})
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<PrescriptionScreen {...screenProps} />)
    fireEvent.click(await screen.findByRole('button', { name: S.prescription.revise }))
    // The revision opens on the patient's identity band, under its own title.
    expect(await screen.findByRole('heading', { level: 1, name: 'Keita Aminata' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: S.prescription.reviseTitle })).toBeInTheDocument()
    expect(screen.getByText(S.prescription.safetyScopeTitle)).toBeInTheDocument()
    expect(
      screen.getByText(
        fmt(S.prescription.reviseHint, { date: formatRecordedDay(original.prescribedAt) }),
      ),
    ).toBeInTheDocument()
    expect(screen.getByDisplayValue(rxLine.label)).toBeInTheDocument()
    expect(screen.getByDisplayValue(rxLine.dosage)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(S.prescription.dosage), {
      target: { value: '1 cp x2' },
    })
    // The button stays disabled until the safety reads settle; a click before that is a no-op.
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: S.prescription.reviseIssue })).toBeEnabled(),
    )
    fireEvent.click(screen.getByRole('button', { name: S.prescription.reviseIssue }))
    await vi.waitFor(() =>
      expect(revisePrescription).toHaveBeenCalledWith(
        rt.db,
        rt.repos,
        original.id,
        expect.objectContaining({
          patientId: keita.id,
          lines: [expect.objectContaining({ label: rxLine.label, dosage: '1 cp x2' })],
        }),
        session.ctx,
        expect.anything(),
      ),
    )
    expect(
      await screen.findByText(fmt(S.prescription.revisedFor, { name: 'Keita Aminata' })),
    ).toBeInTheDocument()
    expect(prescribe).not.toHaveBeenCalled()
    confirm.mockRestore()
  })

  it('renews a prescription noted on a record merged since, for the record that stays', async () => {
    const original = { ...(await sealedRxFor(absorbed.id)), status: 'completed' as const }
    prescriptionsById.set(original.id, original)
    listActivePrescriptions.mockResolvedValue([])
    render(
      <PrescriptionScreen
        {...screenProps}
        intent={{ kind: 'new-prescription', patientId: keita.id, renewOf: original.id }}
      />,
    )
    expect(await screen.findByRole('heading', { name: S.prescription.renewTitle })).toBeInTheDocument()
    expect(screen.getByDisplayValue(rxLine.label)).toBeInTheDocument()
  })

  it('renews a past prescription: a new issue from its lines, under its own title, superseding nothing', async () => {
    const original = { ...(await sealedRxFor(keita.id)), status: 'completed' as const }
    prescriptionsById.set(original.id, original)
    listActivePrescriptions.mockResolvedValue([])
    prescribe.mockResolvedValue({})
    render(
      <PrescriptionScreen
        {...screenProps}
        intent={{ kind: 'new-prescription', patientId: keita.id, renewOf: original.id }}
      />,
    )
    expect(await screen.findByRole('heading', { name: S.prescription.renewTitle })).toBeInTheDocument()
    expect(screen.getByDisplayValue(rxLine.label)).toBeInTheDocument()
    expect(screen.getByDisplayValue(rxLine.dosage)).toBeInTheDocument()
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: S.prescription.issue })).toBeEnabled(),
    )
    fireEvent.click(screen.getByRole('button', { name: S.prescription.issue }))
    await vi.waitFor(() =>
      expect(prescribe).toHaveBeenCalledWith(
        rt.db,
        rt.repos,
        expect.objectContaining({
          patientId: keita.id,
          lines: [expect.objectContaining({ label: rxLine.label, dosage: rxLine.dosage })],
        }),
        session.ctx,
        expect.anything(),
      ),
    )
    expect(revisePrescription).not.toHaveBeenCalled()
  })

  it('starts a prescription from a template: its lines join the form, to be read and issued', async () => {
    listActivePrescriptions.mockResolvedValue([])
    prescribe.mockResolvedValue({})
    render(
      <PrescriptionScreen {...screenProps} intent={{ kind: 'new-prescription', patientId: keita.id }} />,
    )
    const pick = await screen.findByRole('combobox', { name: S.prescription.templateUse })
    fireEvent.change(pick, { target: { value: 'tpl-1' } })
    expect(screen.getByDisplayValue('Artéméther-luméfantrine 20/120 mg')).toBeInTheDocument()
    expect(screen.getByDisplayValue('4 cp matin et soir')).toBeInTheDocument()
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: S.prescription.issue })).toBeEnabled(),
    )
    fireEvent.click(screen.getByRole('button', { name: S.prescription.issue }))
    await vi.waitFor(() =>
      expect(prescribe).toHaveBeenCalledWith(
        rt.db,
        rt.repos,
        expect.objectContaining({
          lines: [expect.objectContaining({ label: 'Artéméther-luméfantrine 20/120 mg' })],
        }),
        session.ctx,
        expect.anything(),
      ),
    )
  })

  it('does not renew from a prescription whose seal does not verify', async () => {
    const unsealed = rxFor(keita.id)
    prescriptionsById.set(unsealed.id, unsealed)
    listActivePrescriptions.mockResolvedValue([])
    render(
      <PrescriptionScreen
        {...screenProps}
        intent={{ kind: 'new-prescription', patientId: keita.id, renewOf: unsealed.id }}
      />,
    )
    expect(await screen.findByText(S.prescription.renewSealBroken)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: S.prescription.renewTitle })).toBeNull()
  })

  it('does not open revise when confirm is refused', async () => {
    listActivePrescriptions.mockResolvedValue([await sealedRxFor(keita.id)])
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<PrescriptionScreen {...screenProps} />)
    fireEvent.click(await screen.findByRole('button', { name: S.prescription.revise }))
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: S.prescription.reviseIssue })).toBeNull()
    expect(revisePrescription).not.toHaveBeenCalled()
    confirm.mockRestore()
  })

  it('does not offer to revise a prescription whose seal does not verify', async () => {
    listActivePrescriptions.mockResolvedValue([rxFor(keita.id)])
    render(<PrescriptionScreen {...screenProps} />)
    expect(await screen.findByText(S.prescription.sealBroken)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: S.prescription.revise })).toBeDisabled()
  })

  it('says when cancelling a prescription failed instead of leaving the board silent', async () => {
    listActivePrescriptions.mockResolvedValue([rxFor(keita.id)])
    cancelPrescription.mockRejectedValue(new Error('IndexedDB write failed'))
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<PrescriptionScreen {...screenProps} />)
    fireEvent.click(await screen.findByRole('button', { name: S.prescription.cancel }))
    expect(await screen.findByText(S.prescription.cancelFailed)).toBeInTheDocument()
    expect(screen.queryByText(S.prescription.cancelled)).toBeNull()
    confirm.mockRestore()
  })

  it('names the allergies to the prescriber, and says which one is not checked', async () => {
    listActivePrescriptions.mockResolvedValue([])
    listActivePatientAllergies.mockResolvedValue([{ id: 'a1', allergenLabel: 'Latex' }])
    patientsById[keita.id] = { ...keita, allergiesSummary: 'Pénicilline (choc)' }
    try {
      render(
        <PrescriptionScreen
          {...screenProps}
          intent={{ kind: 'new-prescription', patientId: keita.id }}
        />,
      )
      expect(await screen.findByText(/^Latex/)).toBeInTheDocument()
      expect(screen.getByRole('list', { name: S.patient.allergies })).toHaveTextContent(
        'Latex,Pénicilline (choc)',
      )
      expect(
        screen.getByText(fmt(S.prescription.safetyFreeTextAllergy, { allergy: 'Pénicilline (choc)' })),
      ).toBeInTheDocument()
    } finally {
      patientsById[keita.id] = keita
    }
  })

  it('says once, in a build without checks, that nothing is checked, and nothing to the contrary', async () => {
    vi.stubEnv('VITE_DISABLE_CLINICAL_SAFETY', 'true')
    listActivePrescriptions.mockResolvedValue([])
    listActivePatientAllergies.mockRejectedValue(new Error('IndexedDB read failed'))
    patientsById[keita.id] = { ...keita, allergiesSummary: 'Pénicilline (choc)' }
    try {
      render(
        <PrescriptionScreen
          {...screenProps}
          intent={{ kind: 'new-prescription', patientId: keita.id }}
        />,
      )
      expect(await screen.findByText(S.prescription.allergiesUnread)).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: /^\+ Paracétamol comprimé 500 mg$/ }))
      fireEvent.click(screen.getByRole('button', { name: /^\+ Ibuprofène/ }))
      for (const dosage of screen.getAllByLabelText(S.prescription.dosage)) {
        fireEvent.change(dosage, { target: { value: '1 cp x3' } })
      }
      expect(screen.getAllByText(S.prescription.safetyDisabledTitle)).toHaveLength(1)
      for (const contrary of [
        S.prescription.safetyScopeTitle,
        S.prescription.safetyReadAllergiesFailed,
        S.prescription.safetyInteractionSilence,
        fmt(S.prescription.safetyFreeTextAllergy, { allergy: 'Pénicilline (choc)' }),
      ]) {
        expect(screen.queryByText(contrary)).toBeNull()
      }
    } finally {
      patientsById[keita.id] = keita
      vi.unstubAllEnvs()
    }
  })

  it('holds issuing while the allergy read has failed, and releases it after a successful retry', async () => {
    listActivePrescriptions.mockResolvedValue([])
    listActivePatientAllergies.mockRejectedValue(new Error('IndexedDB read failed'))
    render(
      <PrescriptionScreen {...screenProps} intent={{ kind: 'new-prescription', patientId: keita.id }} />,
    )
    expect(await screen.findByText(S.prescription.safetyReadAllergiesFailed)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^\+ Paracétamol comprimé 500 mg$/ }))
    fireEvent.change(screen.getByLabelText(S.prescription.dosage), {
      target: { value: '1 cp x3' },
    })
    expect(screen.getByRole('button', { name: S.prescription.issue })).toBeDisabled()

    listActivePatientAllergies.mockResolvedValue([])
    fireEvent.click(screen.getByRole('button', { name: S.prescription.safetyReadRetry }))
    await vi.waitFor(() =>
      expect(screen.queryByText(S.prescription.safetyReadAllergiesFailed)).toBeNull(),
    )
    expect(screen.getByRole('button', { name: S.prescription.issue })).toBeEnabled()
  })

  it('says why issuing failed and keeps the lines the prescriber typed', async () => {
    listActivePrescriptions.mockResolvedValue([])
    prescribe.mockRejectedValue(new Error('IndexedDB write failed'))
    render(
      <PrescriptionScreen {...screenProps} intent={{ kind: 'new-prescription', patientId: keita.id }} />,
    )
    expect(await screen.findByText(/Keita Aminata/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^\+ Paracétamol comprimé 500 mg$/ }))
    fireEvent.change(screen.getByLabelText(S.prescription.dosage), {
      target: { value: '1 cp x3' },
    })
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: S.prescription.issue })).toBeEnabled(),
    )
    fireEvent.click(screen.getByRole('button', { name: S.prescription.issue }))
    expect(await screen.findByText(S.prescription.issueFailed)).toBeInTheDocument()
    expect(screen.getByDisplayValue('1 cp x3')).toBeInTheDocument()
  })

  it('PrescriptionScreen warns when an active prescription seal is missing', async () => {
    listActivePrescriptions.mockResolvedValue([rxFor(keita.id)])
    render(<PrescriptionScreen {...screenProps} />)
    expect(await screen.findByText(S.prescription.sealBroken)).toBeInTheDocument()
    expect(screen.queryByText(S.prescription.sealIntact)).toBeNull()
  })

  it('marks a revision on the active list, and leaves what is checked to the form', async () => {
    const revision = { ...(await sealedRxFor(keita.id)), supersedes: 'rx-previous' }
    listActivePrescriptions.mockResolvedValue([revision])
    render(<PrescriptionScreen {...screenProps} />)
    expect(await screen.findByText(S.prescription.revisionBadge)).toBeInTheDocument()
    expect(screen.queryByText(S.prescription.safetyScopeTitle)).toBeNull()
  })

  it('ImagingScreen marks an exam acquired, then signs the report', async () => {
    listPendingImagingOrders.mockResolvedValue([imgOrder(keita.id)])
    listRecentReportedImagingOrders.mockResolvedValue([])
    markImagesAcquired.mockResolvedValue({})
    recordImagingReport.mockResolvedValue({})
    render(<ImagingScreen {...screenProps} />)
    fireEvent.click(await screen.findByRole('button', { name: S.imaging.markAcquired }))
    await vi.waitFor(() =>
      expect(markImagesAcquired).toHaveBeenCalledWith(rt.db, rt.repos, `img-${keita.id}`, session.ctx),
    )
    fireEvent.click(screen.getByRole('button', { name: S.imaging.writeReport }))
    const conclusion = screen.getByText(S.imaging.conclusion).parentElement?.querySelector('textarea')
    expect(conclusion).toBeTruthy()
    fireEvent.change(conclusion!, { target: { value: 'RAS' } })
    fireEvent.click(screen.getByRole('button', { name: S.imaging.signReport }))
    await vi.waitFor(() =>
      expect(recordImagingReport).toHaveBeenCalledWith(
        rt.db,
        rt.repos,
        `img-${keita.id}`,
        expect.objectContaining({ conclusion: 'RAS' }),
        session.ctx,
      ),
    )
  })

  it('ImagingScreen places a new exam for a searched patient', async () => {
    listPendingImagingOrders.mockResolvedValue([])
    listRecentReportedImagingOrders.mockResolvedValue([])
    orderImaging.mockResolvedValue({})
    render(<ImagingScreen {...screenProps} />)
    fireEvent.click(await screen.findByRole('button', { name: S.imaging.newOrder }))
    fireEvent.change(screen.getByPlaceholderText(S.imaging.searchPatient), { target: { value: 'Ke' } })
    // A match reads the name first, then sex, age and record number to tell namesakes apart.
    fireEvent.click(await screen.findByRole('button', { name: /^Keita Aminata\b/ }))
    fireEvent.change(screen.getByPlaceholderText(S.imaging.indicationPlaceholder), {
      target: { value: 'Douleur lombaire' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.imaging.createOrder }))
    await vi.waitFor(() =>
      expect(orderImaging).toHaveBeenCalledWith(
        rt.db,
        rt.repos,
        expect.objectContaining({ patientId: keita.id, indication: 'Douleur lombaire' }),
        session.ctx,
      ),
    )
  })
})
