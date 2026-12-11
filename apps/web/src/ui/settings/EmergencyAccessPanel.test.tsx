// @vitest-environment jsdom
/**
 * An emergency access is reviewed by someone other than its author, after reading its reason, once.
 * The screen must not offer a decision before the reason, nor to the author, and a refusal that
 * means the list is stale reads it again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type {
  EmergencyAccessEntry,
  EmergencyAccessResponse,
  EmergencyAccessStatus,
  Role,
} from '@kenelafia/api-contract'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { FacilityHttpError } from '@/api/facility'

const mocks = vi.hoisted(() => ({
  fetchEmergencyAccess: vi.fn(),
  fetchEmergencyAccessReason: vi.fn(),
  postEmergencyAccessReview: vi.fn(),
  journalPatientNames: vi.fn(),
}))
vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/facility')>()),
  fetchEmergencyAccess: mocks.fetchEmergencyAccess,
  fetchEmergencyAccessReason: mocks.fetchEmergencyAccessReason,
  postEmergencyAccessReview: mocks.postEmergencyAccessReview,
}))
vi.mock('@/repo/accessLogPatients', () => ({ journalPatientNames: mocks.journalPatientNames }))
vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/config')>()),
  loadSyncToken: () => 'token',
}))
vi.mock('@/ui/account/StepUpDialog', () => ({
  useStepUp: () => vi.fn(),
  runWithStepUp: (_ask: unknown, _who: unknown, act: () => Promise<unknown>) => act(),
}))

import { EmergencyAccessPanel } from './EmergencyAccessPanel'

const T = S.settings.emergencyAccess

const rt = {
  db: {},
  patientIndex: {},
  repos: {
    users: {
      listActive: () =>
        Promise.resolve([
          { id: 'u1', name: 'Admin', username: 'admin' },
          { id: 'u-awa', name: 'Awa Traoré', username: 'awa' },
          { id: 'u-binta', name: 'Binta Coulibaly', username: 'binta' },
        ]),
      listDeleted: () => Promise.resolve([]),
    },
  },
} as unknown as AppRuntime
const site = { siteId: 's1', name: 'Cabinet', codePrefix: 'CAB' } as unknown as SiteSingleton

function signedIn(role: Role): Session {
  return {
    user: { id: 'u1', name: 'Admin', username: 'admin', role },
    ctx: { siteId: 's1', deviceId: 'd', userId: 'u1', role },
  } as unknown as Session
}
const admin = signedIn('ItAdmin')

function entry(over: Partial<EmergencyAccessEntry> = {}): EmergencyAccessEntry {
  return {
    id: 'e1',
    userId: 'u-awa',
    authoritativeUserId: 'u-awa',
    attested: 'attested',
    action: 'break-glass',
    targetType: 'Patient',
    targetId: 'p1',
    emergency: true,
    at: '2026-11-01T10:00:00.000Z',
    actorKind: 'user',
    sessionId: null,
    requestId: null,
    changedFields: null,
    review: null,
    ...over,
  }
}

function answer(
  entries: EmergencyAccessEntry[],
  pendingCount = entries.length,
): EmergencyAccessResponse {
  return { pendingCount, entries, serverTime: '2026-11-01T10:00:00.000Z' }
}

async function firstRow(): Promise<HTMLElement> {
  const table = await screen.findByRole('table')
  return within(table).getAllByRole('row')[1]
}

beforeEach(() => {
  mocks.journalPatientNames.mockResolvedValue((id: string) =>
    id === 'p1' ? 'Konaté Awa (R-1)' : undefined,
  )
  mocks.fetchEmergencyAccess.mockResolvedValue(answer([entry()]))
  mocks.fetchEmergencyAccessReason.mockResolvedValue({ reason: 'patient inconscient' })
  mocks.postEmergencyAccessReview.mockResolvedValue({
    review: { decision: 'justified', reviewedBy: 'u1', reviewedAt: '2026-11-01T11:00:00.000Z' },
  })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('EmergencyAccessPanel — review of emergency accesses', () => {
  it('shows nothing to a role without the journal', () => {
    const { container } = render(
      <EmergencyAccessPanel site={site} session={signedIn('Nurse')} rt={rt} />,
    )
    expect(container).toBeEmptyDOMElement()
    expect(mocks.fetchEmergencyAccess).not.toHaveBeenCalled()
  })

  it('names who acted, on which record, and offers only the reason first', async () => {
    render(<EmergencyAccessPanel site={site} session={admin} rt={rt} />)
    const row = await firstRow()
    expect(await within(row).findByText('Awa Traoré')).toBeInTheDocument()
    expect(await within(row).findByText('Konaté Awa (R-1)')).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: T.showReason })).toBeInTheDocument()
    expect(within(row).queryByRole('button', { name: T.justified })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: fmt(T.pending, { n: 1 }) })).toBeInTheDocument()
  })

  it('reads the reason, then records the decision and reads the list again', async () => {
    render(<EmergencyAccessPanel site={site} session={admin} rt={rt} />)
    const row = await firstRow()
    fireEvent.click(within(row).getByRole('button', { name: T.showReason }))
    expect(await within(row).findByText('patient inconscient')).toBeInTheDocument()
    expect(mocks.fetchEmergencyAccessReason).toHaveBeenCalledWith('s1', 'e1')

    mocks.fetchEmergencyAccess.mockResolvedValue(answer([]))
    fireEvent.click(within(row).getByRole('button', { name: T.escalated }))
    await waitFor(() =>
      expect(mocks.postEmergencyAccessReview).toHaveBeenCalledWith('s1', 'e1', 'escalated'),
    )
    expect(await screen.findByText(T.nonePending)).toBeInTheDocument()
  })

  it('offers no decision to the author, declared or signed in', async () => {
    mocks.fetchEmergencyAccess.mockResolvedValue(
      answer([
        entry({ id: 'own', userId: 'u1', authoritativeUserId: 'u1' }),
        entry({ id: 'sent', userId: 'u-binta', authoritativeUserId: 'u1', attested: 'mismatch' }),
      ]),
    )
    render(<EmergencyAccessPanel site={site} session={admin} rt={rt} />)
    const table = await screen.findByRole('table')
    expect(within(table).getAllByText(T.ownEntry)).toHaveLength(2)
    expect(within(table).queryByRole('button', { name: T.showReason })).not.toBeInTheDocument()
  })

  it('reads the list again when someone else decided first', async () => {
    mocks.postEmergencyAccessReview.mockRejectedValue(
      new FacilityHttpError(409, 'emergency.already_reviewed'),
    )
    render(<EmergencyAccessPanel site={site} session={admin} rt={rt} />)
    const row = await firstRow()
    fireEvent.click(within(row).getByRole('button', { name: T.showReason }))
    fireEvent.click(await within(row).findByRole('button', { name: T.justified }))
    expect(await screen.findByText(T.alreadyReviewed)).toBeInTheDocument()
    await waitFor(() => expect(mocks.fetchEmergencyAccess).toHaveBeenCalledTimes(2))
  })

  it('says who decided what, in the reviewed list', async () => {
    mocks.fetchEmergencyAccess.mockImplementation((_site: string, status: EmergencyAccessStatus) =>
      Promise.resolve(
        status === 'reviewed'
          ? answer(
              [
                entry({
                  review: {
                    decision: 'escalated',
                    reviewedBy: 'u-binta',
                    reviewedAt: '2026-11-02T09:00:00.000Z',
                  },
                }),
              ],
              0,
            )
          : answer([], 0),
      ),
    )
    render(<EmergencyAccessPanel site={site} session={admin} rt={rt} />)
    expect(await screen.findByText(T.nonePending)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: T.reviewed }))
    const row = await firstRow()
    expect(
      await within(row).findByText(
        new RegExp(`^${fmt(T.decidedBy, { decision: T.escalated, name: 'Binta Coulibaly', date: '' })}`),
      ),
    ).toBeInTheDocument()
  })

  it('never reads a failure as an empty list', async () => {
    mocks.fetchEmergencyAccess.mockRejectedValue(new Error('offline'))
    render(<EmergencyAccessPanel site={site} session={admin} rt={rt} />)
    expect(await screen.findByText(T.loadFailed)).toBeInTheDocument()
    expect(screen.queryByText(T.nonePending)).not.toBeInTheDocument()
  })
})
