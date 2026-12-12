// @vitest-environment jsdom
/**
 * The drafts worklist is capped before decryption: the screen shows at most a page of drafts and
 * must say how many it is not showing. A cap that silently drops drafts would read as "that is all
 * there is to sign" — the honest-queue contract broken in a new way.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S, fmt } from '@/i18n'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import type { ClinicalReport } from '@kenelafia/domain/entities'

const listDraftReports = vi.hoisted(() => vi.fn())
const listFinalReports = vi.hoisted(() => vi.fn())
const countDraftReports = vi.hoisted(() => vi.fn())
const coSignReport = vi.hoisted(() => vi.fn())
const signedReportPrintData = vi.hoisted(() => vi.fn())
const confirmSpy = vi.hoisted(() => vi.fn(async () => true))

vi.mock('@/repo/reports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/reports')>()),
  listDraftReports,
  listFinalReports,
  countDraftReports,
  coSignReport,
}))
vi.mock('@/reports/signedReportView', () => ({ signedReportPrintData }))
vi.mock('@/reports/PrintConsultationReport', () => ({
  PrintConsultationReport: () => null,
}))
vi.mock('@/ui/common/ConfirmDialog', () => ({
  useConfirm: () => confirmSpy,
}))

import { ReadGuard } from '@/auth/readGuard'
import { ReportsScreen } from './ReportsScreen'

function draft(i: number, encounterId = `enc-${i}`): ClinicalReport {
  return {
    id: `r-${i}`,
    patientId: `p-${i}`,
    encounterId,
    status: 'draft',
    title: `Draft ${i}`,
    updatedAt: '2026-09-11T10:00:00.000Z',
    updatedAtHlc: `hlc-${i}`,
  } as unknown as ClinicalReport
}

function finalReport(i: number, authorId = 'author-1'): ClinicalReport {
  return {
    id: `f-${i}`,
    patientId: `p-${i}`,
    status: 'final',
    title: `Signed ${i}`,
    finalizedAt: '2026-09-11T11:00:00.000Z',
    updatedAt: '2026-09-11T11:00:00.000Z',
    updatedAtHlc: `hlc-f-${i}`,
    signature: { signatoryId: authorId, signatoryName: 'Dr A', signedAt: '2026-09-11T11:00:00.000Z' },
  } as unknown as ClinicalReport
}

function props(): ModuleScreenProps {
  return {
    rt: {
      db: {},
      repos: {
        patients: { getIncludingDeleted: vi.fn().mockResolvedValue(undefined) },
        users: { getIncludingDeleted: vi.fn().mockResolvedValue({ professionalNumber: 'M-1234' }) },
      },
      readGuard: new ReadGuard(),
    },
    site: { siteId: 'site-1', name: 'Cabinet' },
    session: {
      user: { id: 'reviewer-1', name: 'Dr Rev', role: 'Physician' },
      ctx: { siteId: 'site-1', deviceId: 'd1', userId: 'reviewer-1', role: 'Physician' },
      permissionOverrides: null,
    },
    nav: { dispatch: vi.fn(), goTo: vi.fn() },
  } as unknown as ModuleScreenProps
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ReportsScreen — capped drafts worklist (#45)', () => {
  it('shows the true draft total and a "+N more" row when the page is shorter than the queue', async () => {
    listDraftReports.mockResolvedValue([draft(1), draft(2)])
    listFinalReports.mockResolvedValue([])
    countDraftReports.mockResolvedValue(5)

    render(<ReportsScreen {...props()} />)

    expect(await screen.findByText(fmt(S.worklist.andMore, { n: 3 }))).toBeInTheDocument()
    const heading = screen.getByRole('heading', { name: new RegExp(S.reports.worklistDraftsTitle) })
    // The badge counts the QUEUE, not the page: 5 drafts to sign, 2 of them listed.
    expect(within(heading).getByText('5')).toBeInTheDocument()
  })

  it('shows no overflow row when every draft is listed', async () => {
    listDraftReports.mockResolvedValue([draft(1), draft(2)])
    listFinalReports.mockResolvedValue([])
    countDraftReports.mockResolvedValue(2)

    render(<ReportsScreen {...props()} />)

    const heading = await screen.findByRole('heading', {
      name: new RegExp(S.reports.worklistDraftsTitle),
    })
    expect(await within(heading).findByText('2')).toBeInTheDocument()
    expect(screen.queryByText(fmt(S.worklist.andMore, { n: 0 }))).toBeNull()
    expect(screen.queryByText(/^\+ /)).toBeNull()
  })

  it('asks the repository for a capped page, not the whole queue', async () => {
    listDraftReports.mockResolvedValue([])
    listFinalReports.mockResolvedValue([])
    countDraftReports.mockResolvedValue(0)

    render(<ReportsScreen {...props()} />)

    await screen.findByText(S.reports.worklistNoDrafts)
    expect(listDraftReports).toHaveBeenCalledWith(expect.anything(), expect.anything(), 50)
  })
})

describe('ReportsScreen — row actions', () => {
  it('opens the consultation from a draft row (not just the chart)', async () => {
    listDraftReports.mockResolvedValue([draft(1)])
    listFinalReports.mockResolvedValue([])
    countDraftReports.mockResolvedValue(1)
    const nav = { goTo: vi.fn(), dispatch: vi.fn() }

    render(<ReportsScreen {...props()} nav={nav} />)

    fireEvent.click(await screen.findByRole('button', { name: new RegExp(S.reports.finishInEncounter) }))
    expect(nav.dispatch).toHaveBeenCalledWith({
      kind: 'open-patient',
      patientId: 'p-1',
      encounterId: 'enc-1',
      tab: 'documents',
    })
  })

  it('prints and co-signs a signed report from the worklist', async () => {
    listDraftReports.mockResolvedValue([])
    listFinalReports.mockResolvedValue([finalReport(1)])
    countDraftReports.mockResolvedValue(0)
    signedReportPrintData.mockResolvedValue({ narrative: 'CR' })
    coSignReport.mockResolvedValue({})

    render(<ReportsScreen {...props()} />)

    fireEvent.click(await screen.findByRole('button', { name: new RegExp(S.reports.print) }))
    // The sheet is given the number of each signatory, read from their account.
    await waitFor(() =>
      expect(signedReportPrintData).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'f-1' }),
        new Map([['author-1', 'M-1234']]),
      ),
    )

    const coSignBtn = await screen.findByRole('button', { name: new RegExp(S.reports.coSign) })
    fireEvent.click(coSignBtn)
    await waitFor(() =>
      expect(coSignReport).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'f-1',
        expect.anything(),
      ),
    )
    expect(confirmSpy).toHaveBeenCalled()
  })
})

describe('ReportsScreen — empty', () => {
  it('says where a report is written and leads to the patient records', async () => {
    listDraftReports.mockResolvedValue([])
    listFinalReports.mockResolvedValue([])
    countDraftReports.mockResolvedValue(0)
    const p = props()

    render(<ReportsScreen {...p} />)

    expect(await screen.findByText(S.reports.howToStart)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.reports.openPatients }))
    expect(p.nav.goTo).toHaveBeenCalledWith('patients')
  })
})
