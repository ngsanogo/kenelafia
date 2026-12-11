// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { Role } from '@kenelafia/api-contract'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { AccessLogResult, AccessLogRow } from '@/repo/accessLog'
import { AuditPanel } from './AuditPanel'

const mocks = vi.hoisted(() => ({
  queryAccessLog: vi.fn(),
  logAccessBestEffort: vi.fn(),
  journalPatientNames: vi.fn(),
  downloadTextFile: vi.fn(),
}))
vi.mock('@/repo/accessLog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/accessLog')>()),
  queryAccessLog: mocks.queryAccessLog,
  logAccessBestEffort: mocks.logAccessBestEffort,
}))
vi.mock('@/repo/accessLogPatients', () => ({ journalPatientNames: mocks.journalPatientNames }))
vi.mock('@/ui/common/download', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/ui/common/download')>()),
  downloadTextFile: mocks.downloadTextFile,
}))

const rt = { db: {}, repos: {}, keyProvider: {}, patientIndex: {} } as unknown as AppRuntime
const nameOf = (id: string) => (id === 'p1' ? 'Konaté Awa (R-1)' : undefined)

function signedIn(role: Role): Session {
  return {
    user: { id: 'u1', name: 'Dr Admin', role },
    ctx: { siteId: 's', deviceId: 'd', userId: 'u1', role },
  } as unknown as Session
}
const admin = signedIn('ItAdmin')

function entry(partial: Partial<AccessLogRow>): AccessLogRow {
  return {
    id: 'e1',
    at: '2026-11-01T10:00:00.000Z',
    siteId: 's',
    deviceId: 'd',
    userId: 'u1',
    action: 'view-record',
    ...partial,
  }
}

function answer(rows: AccessLogRow[], more = false): AccessLogResult {
  return { rows, more }
}

/** The search the panel last asked for. */
function lastSearch(): Record<string, unknown> {
  return mocks.queryAccessLog.mock.lastCall?.[1] as Record<string, unknown>
}

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('AuditPanel — a read failure must not read as "nobody accessed anything"', () => {
  it('says the log could NOT be loaded when the read throws', async () => {
    mocks.journalPatientNames.mockResolvedValue(nameOf)
    mocks.queryAccessLog.mockRejectedValue(new Error('base indisponible'))

    render(<AuditPanel rt={rt} session={admin} />)

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())
    expect(screen.getByRole('alert')).toHaveTextContent(S.settings.auditLoadError)
    expect(screen.queryByText(S.settings.auditEmpty)).not.toBeInTheDocument()
  })

  it('also says it when the patients’ names cannot be read: a search by name would miss entries', async () => {
    mocks.journalPatientNames.mockRejectedValue(new Error('dossiers illisibles'))
    mocks.queryAccessLog.mockResolvedValue(answer([]))

    render(<AuditPanel rt={rt} session={admin} />)

    expect(await screen.findByRole('alert')).toHaveTextContent(S.settings.auditLoadError)
    expect(screen.queryByText(S.settings.auditEmpty)).not.toBeInTheDocument()
  })

  it('still says "no access recorded" when the read genuinely returns nothing', async () => {
    mocks.journalPatientNames.mockResolvedValue(nameOf)
    mocks.queryAccessLog.mockResolvedValue(answer([]))

    render(<AuditPanel rt={rt} session={admin} />)

    await waitFor(() => expect(screen.getByText(S.settings.auditEmpty)).toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows a loading skeleton, not a bare line, while the log loads (#298)', async () => {
    mocks.journalPatientNames.mockResolvedValue(nameOf)
    mocks.queryAccessLog.mockResolvedValue(answer([]))

    render(<AuditPanel rt={rt} session={admin} />)

    expect(screen.getByRole('status')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })
})

describe('AuditPanel — search', () => {
  it('searches when asked, not at each keystroke, and says when nothing matches', async () => {
    mocks.journalPatientNames.mockResolvedValue(nameOf)
    mocks.queryAccessLog.mockResolvedValue(answer([]))
    render(<AuditPanel rt={rt} session={admin} />)
    await screen.findByText(S.settings.auditEmpty)
    const before = mocks.queryAccessLog.mock.calls.length

    fireEvent.change(screen.getByLabelText(S.settings.auditQueryPatient), {
      target: { value: ' Konaté ' },
    })
    // Let a search started by the typing reach the journal, if there is one.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    const whileTyping = mocks.queryAccessLog.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: S.common.search }))

    expect(await screen.findByText(S.settings.auditNoMatch)).toBeInTheDocument()
    expect(whileTyping).toBe(before)
    expect(lastSearch()).toMatchObject({ patientQuery: 'Konaté', patientNameOf: nameOf })
  })

  it('shows the patient’s name and what was printed, and says when older entries also match', async () => {
    mocks.journalPatientNames.mockResolvedValue(nameOf)
    const printed = entry({ action: 'print', targetType: 'receipt', targetId: 'p1' })
    mocks.queryAccessLog.mockResolvedValue(
      answer([{ ...printed, patientName: 'Konaté Awa (R-1)' }], true),
    )

    render(<AuditPanel rt={rt} session={admin} />)

    expect(await screen.findByText('Konaté Awa (R-1)')).toBeInTheDocument()
    expect(
      screen.getByText(`${S.settings.auditActions.print} (${S.settings.auditPrintKinds.receipt})`),
    ).toBeInTheDocument()
    expect(screen.getByText(fmt(S.settings.auditMore, { n: 1 }))).toBeInTheDocument()
  })

  it('a reader who may not read patients searches by id, and no name is looked up', async () => {
    mocks.queryAccessLog.mockResolvedValue(answer([entry({ targetId: 'p1' })]))

    render(<AuditPanel rt={rt} session={signedIn('TechnicalSupport')} />)

    expect(await screen.findByText('p1')).toBeInTheDocument()
    expect(screen.getByLabelText(S.settings.auditQueryPatientId)).toBeInTheDocument()
    expect(screen.queryByLabelText(S.settings.auditQueryPatient)).not.toBeInTheDocument()
    expect(mocks.journalPatientNames).not.toHaveBeenCalled()
    expect(lastSearch().patientNameOf).toBeUndefined()
  })

  it('exports every match, not only those shown, and journals the export first', async () => {
    mocks.journalPatientNames.mockResolvedValue(nameOf)
    const order: string[] = []
    mocks.logAccessBestEffort.mockImplementation(async () => void order.push('journalled'))
    mocks.downloadTextFile.mockImplementation(() => void order.push('downloaded'))
    mocks.queryAccessLog.mockImplementation(async (_db: unknown, q: { limit?: number }) =>
      q.limit === Infinity
        ? answer([entry({ id: 'a' }), entry({ id: 'b' })])
        : answer([entry({ id: 'a' })], true),
    )
    render(<AuditPanel rt={rt} session={admin} />)

    const button = await screen.findByRole('button', { name: S.settings.auditExportCsv })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)

    await waitFor(() => expect(order).toEqual(['journalled', 'downloaded']))
    expect(mocks.logAccessBestEffort.mock.lastCall?.[1]).toMatchObject({
      action: 'export',
      targetType: 'AccessLog',
      targetLabel: 'local:2',
    })
    const csv = mocks.downloadTextFile.mock.lastCall?.[0] as string
    expect(csv.split('\n')).toHaveLength(3)
  })
})
