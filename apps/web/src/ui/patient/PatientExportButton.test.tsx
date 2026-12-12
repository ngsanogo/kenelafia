// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { PatientExportButton } from './PatientExportButton'
import { ExportConfirmProvider } from '@/ui/common/ExportConfirmDialog'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Patient } from '@kenelafia/domain/entities'

/**
 * UI gate for FHIR export (`data:export`) and the withheld-diagnosis suffix when
 * `diagnosisCodesWithheld > 0`. Service guard is tested in `repo/fhirExport.test.ts`.
 */

const { mockExport, mockSummary, mockDownload } = vi.hoisted(() => ({
  mockExport: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  mockSummary: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  mockDownload: vi.fn<(...args: unknown[]) => void>(),
}))
vi.mock('@/repo/fhirExport', () => ({ exportPatientFhir: (...args: unknown[]) => mockExport(...args) }))
vi.mock('@/repo/patientSummaryExport', () => ({
  exportPatientSummary: (...args: unknown[]) => mockSummary(...args),
}))
vi.mock('@/ui/common/download', () => ({
  downloadTextFile: (...args: unknown[]) => mockDownload(...args),
}))

const rt = {} as unknown as AppRuntime
const patient = {
  id: 'p1',
  readableId: 'CSK-1',
  family: 'Traoré',
  given: ['Awa'],
} as unknown as Patient

function session(role: 'Physician' | 'ItAdmin', overrides?: Session['permissionOverrides']): Session {
  return {
    user: { role },
    permissionOverrides: overrides,
    ctx: { siteId: 's', deviceId: 'd', userId: 'u', role, permissionOverrides: overrides },
  } as unknown as Session
}

describe('PatientExportButton — RBAC gate (UI)', () => {
  afterEach(cleanup)

  it('shows the export button for the administrator (data:export)', () => {
    render(<PatientExportButton rt={rt} session={session('ItAdmin')} patient={patient} />)
    expect(screen.getByRole('button', { name: /Exporter \(FHIR\)/ })).toBeInTheDocument()
  })

  it('HIDES the button from the physician (no data:export)', () => {
    const { container } = render(
      <PatientExportButton rt={rt} session={session('Physician')} patient={patient} />,
    )
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('shows the button when data:export is granted through UserPolicy', () => {
    render(
      <PatientExportButton
        rt={rt}
        session={session('Physician', { grant: ['data:export'], revoke: [] })}
        patient={patient}
      />,
    )
    expect(screen.getByRole('button', { name: /Exporter \(FHIR\)/ })).toBeInTheDocument()
  })
})

describe('PatientExportButton — who exports', () => {
  afterEach(() => {
    cleanup()
    mockExport.mockReset()
  })

  it('tells the service the exceptions of the person, not their role alone', async () => {
    const granted = { grant: ['data:export' as const], revoke: [] }
    mockExport.mockResolvedValue({ patient, bundle: {}, observationCount: 0 })
    render(<PatientExportButton rt={rt} session={session('Physician', granted)} patient={patient} />)
    fireEvent.click(screen.getByRole('button', { name: /Exporter \(FHIR\)/ }))
    expect(await screen.findByRole('status')).toBeInTheDocument()
    expect(mockExport.mock.calls[0]?.[3]).toMatchObject({
      role: 'Physician',
      permissionOverrides: granted,
    })
  })
})

describe('PatientExportButton — sensitive visits', () => {
  afterEach(cleanup)

  const factsSeenBy = async (overrides?: Session['permissionOverrides']) => {
    render(
      <ExportConfirmProvider>
        <PatientExportButton rt={rt} session={session('ItAdmin', overrides)} patient={patient} />
      </ExportConfirmProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: /Exporter \(FHIR\)/ }))
    await screen.findByRole('radio', { name: /Dossier complet/ })
    return screen.queryByText(S.exportGate.factSensitiveWithheld)
  }

  it('says before the export that they stay out, to whoever may not open them', async () => {
    expect(await factsSeenBy({ grant: [], revoke: ['clinical:read:sensitive'] })).toBeInTheDocument()
  })

  it('says nothing of it to who may', async () => {
    expect(await factsSeenBy()).toBeNull()
  })
})

describe('PatientExportButton — 1.9 barrier (UI)', () => {
  afterEach(() => {
    cleanup()
    mockExport.mockReset()
  })

  it('reports the withholding when candidate diagnoses were held back (withheld > 0)', async () => {
    mockExport.mockResolvedValue({
      patient,
      bundle: {},
      observationCount: 2,
      reportCount: 0,
      documentCount: 0,
      diagnosisCodesWithheld: 1,
    })
    render(<PatientExportButton rt={rt} session={session('ItAdmin')} patient={patient} />)

    fireEvent.click(screen.getByRole('button', { name: /Exporter \(FHIR\)/ }))

    const expected = `${S.patient.exportFhirDone.replace('{n}', '2')} ${S.patient.exportFhirDxWithheld}`
    expect(await screen.findByText(expected)).toBeInTheDocument()
  })

  it('does NOT add the suffix when nothing was held back (withheld = 0)', async () => {
    mockExport.mockResolvedValue({
      patient,
      bundle: {},
      observationCount: 2,
      reportCount: 0,
      documentCount: 0,
      diagnosisCodesWithheld: 0,
    })
    render(<PatientExportButton rt={rt} session={session('ItAdmin')} patient={patient} />)

    fireEvent.click(screen.getByRole('button', { name: /Exporter \(FHIR\)/ }))

    // Exact match — success text alone, no withheld suffix.
    expect(await screen.findByText(S.patient.exportFhirDone.replace('{n}', '2'))).toBeInTheDocument()
    expect(screen.queryByText(new RegExp('non inclus'))).toBeNull()
  })

  it('reports the included documents (reports + attachments) when there are any', async () => {
    mockExport.mockResolvedValue({
      patient,
      bundle: {},
      observationCount: 1,
      reportCount: 2,
      documentCount: 3,
      diagnosisCodesWithheld: 0,
    })
    render(<PatientExportButton rt={rt} session={session('ItAdmin')} patient={patient} />)

    fireEvent.click(screen.getByRole('button', { name: /Exporter \(FHIR\)/ }))

    const expected = `${S.patient.exportFhirDone.replace('{n}', '1')} ${S.patient.exportFhirDocuments
      .replace('{r}', '2')
      .replace('{d}', '3')}`
    expect(await screen.findByText(expected)).toBeInTheDocument()
  })
})

describe('PatientExportButton — the International Patient Summary', () => {
  afterEach(() => {
    cleanup()
    mockExport.mockReset()
    mockSummary.mockReset()
    mockDownload.mockReset()
  })

  it('says a sensitive visit stays out, then exports the summary and not the record', async () => {
    mockSummary.mockResolvedValue({ patient, document: { type: 'document' } })
    render(
      <ExportConfirmProvider>
        <PatientExportButton rt={rt} session={session('ItAdmin')} patient={patient} />
      </ExportConfirmProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: /Exporter \(FHIR\)/ }))
    expect(await screen.findByRole('radio', { name: /Dossier complet/ })).toBeChecked()
    expect(screen.queryByText(S.exportGate.factSummarySensitive)).toBeNull()

    fireEvent.click(screen.getByRole('radio', { name: /Résumé patient international/ }))
    expect(screen.getByText(S.exportGate.factSummarySensitive)).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText(S.exportGate.reasonPlaceholderIdentifying), {
      target: { value: 'transfert' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.exportGate.confirm }))

    expect(await screen.findByText(S.patient.exportSummaryDone)).toBeInTheDocument()
    expect(mockSummary.mock.calls[0]?.[3]).toMatchObject({ reason: 'transfert' })
    expect(mockExport).not.toHaveBeenCalled()
    expect(mockDownload.mock.calls[0]?.[1]).toMatch(/^patient-summary-CSK-1-/)
  })
})
