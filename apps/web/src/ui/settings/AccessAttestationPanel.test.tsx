// @vitest-environment jsdom
/**
 * The central journal must answer "who opened this record" without accusing the wrong person, and
 * reading it must not fill it: each read the server answers is itself journalled.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type {
  AccessAuditEntry,
  FacilityAccessAuditQuery,
  FacilityAccessAuditResponse,
  Role,
} from '@kenelafia/api-contract'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'

const mocks = vi.hoisted(() => ({
  fetchFacilityAccessAudit: vi.fn(),
  exportFacilityAccessAuditCsv: vi.fn(),
  journalPatientNames: vi.fn(),
  downloadBlob: vi.fn(),
}))
vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/facility')>()),
  fetchFacilityAccessAudit: mocks.fetchFacilityAccessAudit,
  exportFacilityAccessAuditCsv: mocks.exportFacilityAccessAuditCsv,
}))
vi.mock('@/ui/common/download', () => ({ downloadBlob: mocks.downloadBlob }))
vi.mock('@/repo/accessLogPatients', () => ({ journalPatientNames: mocks.journalPatientNames }))
vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/config')>()),
  loadSyncToken: () => 'token',
}))
vi.mock('@/ui/account/StepUpDialog', () => ({
  useStepUp: () => vi.fn(),
  runWithStepUp: (_ask: unknown, _who: unknown, act: () => Promise<unknown>) => act(),
}))

import { FacilityHttpError } from '@/api/facility'
import { AccessAttestationPanel } from './AccessAttestationPanel'

const T = S.settings.accessAttestation

const rt = {
  db: {},
  patientIndex: {},
  repos: {
    users: {
      listActive: () =>
        Promise.resolve([
          { id: 'u-awa', name: 'Awa Traoré', username: 'awa' },
          { id: 'u-binta', name: 'Binta Coulibaly', username: 'binta' },
        ]),
      listDeleted: () => Promise.resolve([{ id: 'u-left', name: 'Moussa Diarra' }]),
    },
  },
} as unknown as AppRuntime
const site = { siteId: 's1', name: 'Cabinet', codePrefix: 'CAB' } as unknown as SiteSingleton

function signedIn(role: Role, permissionOverrides?: unknown): Session {
  return {
    user: { id: 'u1', name: 'Admin', username: 'admin', role },
    ctx: { siteId: 's1', deviceId: 'd', userId: 'u1', role },
    permissionOverrides,
  } as unknown as Session
}
const admin = signedIn('ItAdmin')

function entry(over: Partial<AccessAuditEntry> = {}): AccessAuditEntry {
  return {
    id: 'e1',
    userId: 'u-awa',
    attested: 'attested',
    action: 'view-record',
    targetType: 'Patient',
    targetId: 'p1',
    emergency: false,
    at: '2026-11-01T10:00:00.000Z',
    actorKind: 'user',
    sessionId: null,
    requestId: null,
    changedFields: null,
    ...over,
  }
}

function answer(recent: AccessAuditEntry[]): FacilityAccessAuditResponse {
  return {
    counts: { attested: recent.length, unbound: 0, mismatch: 0 },
    recent,
    hasMore: false,
    serverTime: '2026-11-01T10:00:00.000Z',
  }
}

function lastQuery(): FacilityAccessAuditQuery {
  return mocks.fetchFacilityAccessAudit.mock.lastCall?.[1] as FacilityAccessAuditQuery
}

async function rows(): Promise<HTMLElement[]> {
  const table = await screen.findByRole('table')
  return within(table).getAllByRole('row').slice(1)
}

beforeEach(() => {
  mocks.journalPatientNames.mockResolvedValue((id: string) =>
    id === 'p1' ? 'Konaté Awa (R-1)' : undefined,
  )
  mocks.fetchFacilityAccessAudit.mockResolvedValue(answer([entry()]))
})
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

describe('AccessAttestationPanel — who opened which record', () => {
  it('names the person, the record and the action', async () => {
    render(<AccessAttestationPanel site={site} session={admin} rt={rt} />)
    const [row] = await rows()
    expect(await within(row).findByText('Awa Traoré')).toBeInTheDocument()
    expect(await within(row).findByText('Konaté Awa (R-1)')).toBeInTheDocument()
    expect(within(row).getByText(S.settings.auditActions['view-record'])).toBeInTheDocument()
  })

  it('names a colleague whose account is closed', async () => {
    mocks.fetchFacilityAccessAudit.mockResolvedValue(answer([entry({ userId: 'u-left' })]))
    render(<AccessAttestationPanel site={site} session={admin} rt={rt} />)
    const [row] = await rows()
    expect(await within(row).findByText('Moussa Diarra')).toBeInTheDocument()
  })

  it('on a mismatch, says who was signed in and whom the workstation declared', async () => {
    mocks.fetchFacilityAccessAudit.mockResolvedValue(
      answer([entry({ attested: 'mismatch', authoritativeUserId: 'u-binta' })]),
    )
    render(<AccessAttestationPanel site={site} session={admin} rt={rt} />)
    const [row] = await rows()
    expect(
      await within(row).findByText(fmt(T.personSignedIn, { name: 'Binta Coulibaly' })),
    ).toBeInTheDocument()
    expect(within(row).getByText(fmt(T.personDeclared, { name: 'Awa Traoré' }))).toBeInTheDocument()
    // The declared name never stands alone, as if it were the person who read the record.
    expect(within(row).queryByText('Awa Traoré')).toBeNull()
  })

  it('marks the author of an unbound entry as only declared', async () => {
    mocks.fetchFacilityAccessAudit.mockResolvedValue(answer([entry({ attested: 'unbound' })]))
    render(<AccessAttestationPanel site={site} session={admin} rt={rt} />)
    const [row] = await rows()
    expect(
      await within(row).findByText(fmt(T.personDeclared, { name: 'Awa Traoré' })),
    ).toBeInTheDocument()
  })

  it('shows the id of a person it cannot name, and of a record that is not a patient', async () => {
    mocks.fetchFacilityAccessAudit.mockResolvedValue(
      answer([entry({ userId: 'person-elsewhere', targetType: 'FormResponse', targetId: 'f1' })]),
    )
    render(<AccessAttestationPanel site={site} session={admin} rt={rt} />)
    const [row] = await rows()
    expect(within(row).getByText('person-elsewhere')).toBeInTheDocument()
    expect(within(row).getByText('Questionnaire rempli · f1')).toBeInTheDocument()
  })

  it('does not look up patient names for a reader who may not read patients', async () => {
    const session = signedIn('ItAdmin', { revoke: ['patient:read'], grant: [] })
    const { sessionCan } = await import('@/auth/session')
    expect(sessionCan(session, 'admin:access')).toBe(true)
    expect(sessionCan(session, 'patient:read')).toBe(false)

    render(<AccessAttestationPanel site={site} session={session} rt={rt} />)
    const [row] = await rows()
    expect(await within(row).findByText('Awa Traoré')).toBeInTheDocument()
    expect(within(row).getByText(/p1/)).toBeInTheDocument()
    expect(mocks.journalPatientNames).not.toHaveBeenCalled()
  })

  it('keeps the entries and the staff names, and says so, when the patients’ names cannot be read', async () => {
    mocks.journalPatientNames.mockRejectedValue(new Error('records unreadable'))
    render(<AccessAttestationPanel site={site} session={admin} rt={rt} />)
    expect(await screen.findByText(T.namesFailed)).toBeInTheDocument()
    const [row] = await rows()
    expect(await within(row).findByText('Awa Traoré')).toBeInTheDocument()
    expect(within(row).getByText(/p1/)).toBeInTheDocument()
  })

  it('adds the older entries under the others, in the same search, until there are none', async () => {
    const page = (from: number, hasMore: boolean) => ({
      ...answer(Array.from({ length: 20 }, (_, i) => entry({ id: `e${from + i}` }))),
      hasMore,
    })
    mocks.fetchFacilityAccessAudit.mockResolvedValue(page(0, true))
    render(<AccessAttestationPanel site={site} session={admin} rt={rt} />)
    expect(await rows()).toHaveLength(lastQuery().limit ?? 0)
    const search = lastQuery()

    mocks.fetchFacilityAccessAudit.mockResolvedValue(page(20, false))
    fireEvent.click(screen.getByRole('button', { name: S.common.loadMore }))
    await vi.waitFor(async () => expect(await rows()).toHaveLength(40))
    expect(lastQuery()).toEqual({ ...search, beforeId: 'e19' })
    expect(screen.queryByRole('button', { name: S.common.loadMore })).toBeNull()
  })

  it('keeps the entries on screen, and says so, when the older ones cannot be read', async () => {
    mocks.fetchFacilityAccessAudit.mockResolvedValue({ ...answer([entry()]), hasMore: true })
    render(<AccessAttestationPanel site={site} session={admin} rt={rt} />)
    await rows()
    mocks.fetchFacilityAccessAudit.mockRejectedValue(new Error('unreachable'))
    fireEvent.click(screen.getByRole('button', { name: S.common.loadMore }))
    expect(await screen.findByText(T.olderFailed)).toBeInTheDocument()
    expect(await rows()).toHaveLength(1)
    expect(screen.getByRole('button', { name: S.common.loadMore })).toBeEnabled()
  })
})

describe('AccessAttestationPanel — a read is journalled, so it is asked for', () => {
  it('reads once when opened, not while a filter is typed, and once per search', async () => {
    render(<AccessAttestationPanel site={site} session={admin} rt={rt} />)
    await rows()
    expect(mocks.fetchFacilityAccessAudit).toHaveBeenCalledTimes(1)

    const record = screen.getByLabelText(T.filterTarget)
    for (const value of ['1', '1a', '1a2']) fireEvent.change(record, { target: { value } })
    fireEvent.change(screen.getByLabelText(T.filterAction), { target: { value: 'print' } })
    expect(mocks.fetchFacilityAccessAudit).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: S.common.search }))
    await vi.waitFor(() => expect(mocks.fetchFacilityAccessAudit).toHaveBeenCalledTimes(2))
    expect(lastQuery()).toMatchObject({ targetId: '1a2', action: 'print' })
  })

  it('exports the search on screen, not a filter still being typed', async () => {
    mocks.exportFacilityAccessAuditCsv.mockRejectedValue(new Error('stop before the download'))
    render(<AccessAttestationPanel site={site} session={admin} rt={rt} />)
    await rows()
    fireEvent.change(screen.getByLabelText(T.filterTarget), { target: { value: 'typed-only' } })
    fireEvent.click(screen.getByRole('button', { name: T.exportCsv }))
    await vi.waitFor(() => expect(mocks.exportFacilityAccessAuditCsv).toHaveBeenCalledTimes(1))
    const exported = mocks.exportFacilityAccessAuditCsv.mock.lastCall?.[1] as FacilityAccessAuditQuery
    expect(exported).toEqual(lastQuery())
    expect(exported.targetId).not.toBe('typed-only')
  })

  async function exportNow() {
    render(<AccessAttestationPanel site={site} session={admin} rt={rt} />)
    await rows()
    fireEvent.click(screen.getByRole('button', { name: T.exportCsv }))
    await vi.waitFor(() => expect(mocks.exportFacilityAccessAuditCsv).toHaveBeenCalledTimes(1))
  }

  it('says that the file stops at the latest entries when the server stopped there', async () => {
    mocks.exportFacilityAccessAuditCsv.mockResolvedValue({ file: new Blob(['x']), capped: true })
    await exportNow()
    const note = await screen.findByRole('alert')
    expect(note.textContent?.replace(/\s/g, ' ')).toContain('10 000 accès les plus récents')
    expect(mocks.downloadBlob).toHaveBeenCalledTimes(1)
  })

  it('says nothing of a whole file', async () => {
    mocks.exportFacilityAccessAuditCsv.mockResolvedValue({ file: new Blob(['x']), capped: false })
    await exportNow()
    await vi.waitFor(() => expect(mocks.downloadBlob).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['a password prompt that was closed', new FacilityHttpError(401, 'auth.step_up_required'), []],
    ['an export that failed', new Error('unreachable'), [T.exportFailed]],
  ])('keeps the journal on screen after %s', async (_case, failure, said) => {
    mocks.exportFacilityAccessAuditCsv.mockRejectedValue(failure)
    await exportNow()
    const button = screen.getByRole('button', { name: T.exportCsv })
    await vi.waitFor(() => expect(button).toBeEnabled())
    expect(await rows()).toHaveLength(1)
    expect(screen.queryAllByRole('alert').map((e) => e.textContent)).toEqual(said)
    expect(screen.queryByText(T.loadFailed)).toBeNull()
  })

  it.each([
    ['Africa/Nairobi', '2026-10-03T21:00:00.000Z', '2026-10-04T20:59:59.999Z'],
    ['America/Bogota', '2026-10-04T05:00:00.000Z', '2026-10-05T04:59:59.999Z'],
  ])('reads both ends of the period in the workstation’s time (%s)', async (zone, from, to) => {
    vi.stubEnv('TZ', zone)
    render(<AccessAttestationPanel site={site} session={admin} rt={rt} />)
    await rows()
    fireEvent.change(screen.getByLabelText(T.filterFrom), { target: { value: '2026-10-04' } })
    fireEvent.change(screen.getByLabelText(T.filterTo), { target: { value: '2026-10-04' } })
    const search = screen.queryByRole('button', { name: S.common.search })
    if (search) fireEvent.click(search)
    await vi.waitFor(() => expect(lastQuery().to).toBe(to))
    expect(lastQuery().from).toBe(from)
  })
})
