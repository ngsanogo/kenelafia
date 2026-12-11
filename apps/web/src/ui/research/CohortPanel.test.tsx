// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { CohortPanel } from './CohortPanel'
import { fmt, S } from '@/i18n'
import { CohortTooSmallError } from '@/repo/researchExport'
import { __resetContentTrustForTests } from '@/clinical/contentTrust'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'

/**
 * Cohort panel rendering — export gate (preview required, then confirmation via useExportConfirm
 * auto-fallback outside the provider).
 */

const { mockCohort, mockOmop, mockPreview } = vi.hoisted(() => ({
  mockCohort: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  mockOmop: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  mockPreview: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}))
vi.mock('@/repo/researchExport', async (orig) => ({
  ...(await orig<typeof import('@/repo/researchExport')>()),
  exportResearchCohort: (...args: unknown[]) => mockCohort(...args),
}))
vi.mock('@/repo/cohort', () => ({
  previewCohort: (...args: unknown[]) => mockPreview(...args),
}))
vi.mock('@/repo/omopExport', () => ({
  exportOmopCdm: (...args: unknown[]) => mockOmop(...args),
}))
vi.mock('@/ui/common/download', () => ({ downloadTextFile: vi.fn(), downloadBlob: vi.fn() }))

const rt = {} as unknown as AppRuntime
function admin(): Session {
  return {
    user: { role: 'ItAdmin', id: 'u', name: 'Dr Sup' },
    ctx: { siteId: 's', deviceId: 'd', userId: 'u', role: 'ItAdmin' },
    pseudonymKey: {} as CryptoKey,
  } as unknown as Session
}

async function previewThenExport() {
  mockPreview.mockResolvedValue({ matching: 3, eligible: 3, excludedNoConsent: 0 })
  fireEvent.click(screen.getByRole('button', { name: S.cohort.preview }))
  await waitFor(() => expect(screen.getByRole('button', { name: /Exporter \(CSV/ })).not.toBeDisabled())
  fireEvent.click(screen.getByRole('button', { name: /Exporter \(CSV/ }))
}

afterEach(() => {
  cleanup()
  __resetContentTrustForTests()
  mockCohort.mockReset()
  mockOmop.mockReset()
  mockPreview.mockReset()
})

describe('CohortPanel — export gate (preview + post-export message)', () => {
  it('keeps export disabled until a preview has run', () => {
    render(<CohortPanel rt={rt} session={admin()} />)
    expect(screen.getByRole('button', { name: /Exporter \(CSV/ })).toBeDisabled()
    expect(screen.getByText(S.exportGate.previewRequired)).toBeInTheDocument()
  })

  it('appends the withholding suffix when diagnoses were actually withheld (withheld > 0)', async () => {
    mockCohort.mockResolvedValue({
      csv: 'x',
      fhirBundle: { entry: [] },
      included: 3,
      suppressed: 0,
      k: 5,
      minClassSize: 3,
      diagnosisCodesWithheld: 2,
      protocolRef: 'TEST-PROTOCOL-01',
    })
    render(<CohortPanel rt={rt} session={admin()} />)
    await previewThenExport()

    const done = S.cohort.exportDone.replace('{n}', '3').replace('{s}', '0').replace('{k}', '5')
    expect(await screen.findByText(`${done} ${S.cohort.dxWithheld}`)).toBeInTheDocument()
  })

  it('does NOT append the suffix when nothing was withheld (withheld = 0)', async () => {
    mockCohort.mockResolvedValue({
      csv: 'x',
      fhirBundle: { entry: [] },
      included: 3,
      suppressed: 0,
      k: 5,
      minClassSize: 3,
      diagnosisCodesWithheld: 0,
      protocolRef: 'TEST-PROTOCOL-01',
    })
    render(<CohortPanel rt={rt} session={admin()} />)
    await previewThenExport()

    const done = S.cohort.exportDone.replace('{n}', '3').replace('{s}', '0').replace('{k}', '5')
    expect(await screen.findByText(done)).toBeInTheDocument()
    expect(screen.queryByText(S.cohort.dxWithheld)).toBeNull()
  })

  it('surfaces a clear message when OMOP export refuses a cohort below the minimum size', async () => {
    mockOmop.mockRejectedValue(new CohortTooSmallError(3, 5))
    mockPreview.mockResolvedValue({ matching: 3, eligible: 3, excludedNoConsent: 0 })
    render(<CohortPanel rt={rt} session={admin()} />)
    fireEvent.click(screen.getByRole('button', { name: S.cohort.preview }))
    await waitFor(() => expect(screen.getByRole('button', { name: /Exporter OMOP/ })).not.toBeDisabled())
    fireEvent.click(screen.getByRole('button', { name: /Exporter OMOP/ }))
    expect(
      await screen.findByText(fmt(S.cohort.exportTooSmall, { n: '3', min: '5' })),
    ).toBeInTheDocument()
  })
})
