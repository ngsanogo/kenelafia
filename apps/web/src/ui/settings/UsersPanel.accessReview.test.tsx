// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { User } from '@kenelafia/domain/entities'
import { S, fmt } from '@/i18n'
import { FacilityHttpError, listFacilityMfaUsers, postEntitlementReview } from '@/api/facility'
import { formatRecordedDate, formatRecordedDateTime } from '@/ui/agenda/agendaFormat'
import { deactivateUser } from '@/auth/userManagement'
import { UsersPanel } from './UsersPanel'

vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/config')>()),
  loadSyncToken: () => 'device-token',
}))
vi.mock('@/app/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/runtime')>()),
  loadSite: vi.fn(async () => ({ siteId: 'site-a' })),
}))
const account = (id: string, name: string, role: string) =>
  ({ id, kind: 'User', name, username: id, role }) as unknown as User
const self = account('u-admin', 'Admin', 'ItAdmin')
const doctor = account('u-doc', 'Dr Diallo', 'Physician')
const nurse = { ...account('u-nurse', 'Ibrahim Touré', 'Nurse'), accessEndsOn: '2099-06-30' } as User
vi.mock('@/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/session')>()),
  listActiveUsers: vi.fn(async () => [self, doctor, nurse]),
  listInactiveUsers: vi.fn(async () => []),
  sessionCan: () => true,
}))
vi.mock('@/auth/userPolicy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/userPolicy')>()),
  activeUserPolicyIds: vi.fn(async () => new Set<string>()),
}))
vi.mock('@/auth/userManagement', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/userManagement')>()),
  deactivateUser: vi.fn(async () => ({ ok: true, user: nurse })),
}))
vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/facility')>()),
  fetchEntitlementReview: vi.fn(async () => ({ latest: null })),
  listFacilityMfaUsers: vi.fn(async () => ({ users: [], siteEnabled: false, siteMandatory: false })),
  postEntitlementReview: vi.fn(async () => ({ latest: {} })),
}))

const rt = { db: {} } as unknown as AppRuntime
const session = {
  user: { id: 'u-admin', role: 'ItAdmin', name: 'Admin' },
  ctx: { siteId: 'site-a', deviceId: 'd', userId: 'u-admin', role: 'ItAdmin' },
} as unknown as Session

async function startReview() {
  render(<UsersPanel rt={rt} session={session} />)
  fireEvent.click(await screen.findByRole('button', { name: S.settings.entitlementReviewStart }))
}
function decide(name: string, decision: 'keep' | 'remove') {
  fireEvent.change(
    screen.getByRole('combobox', { name: fmt(S.settings.entitlementReviewDecision, { name }) }),
    {
      target: { value: decision },
    },
  )
}
const save = () => screen.getByRole('button', { name: S.settings.entitlementReviewSave })

describe('the access review, a decision for each account', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('records only once every account has its decision, oneself kept', async () => {
    await startReview()
    expect(save()).toBeDisabled()
    expect(screen.getByText(fmt(S.settings.entitlementReviewRemaining, { n: 2 }))).toBeInTheDocument()
    // One's own account cannot be removed from itself.
    expect(
      screen.getByRole('combobox', {
        name: fmt(S.settings.entitlementReviewDecision, { name: 'Admin' }),
      }),
    ).toBeDisabled()

    decide('Dr Diallo', 'keep')
    expect(save()).toBeDisabled()
    decide('Ibrahim Touré', 'keep')
    fireEvent.click(save())

    await vi.waitFor(() =>
      expect(postEntitlementReview).toHaveBeenCalledWith('site-a', {
        decisions: [
          { userId: 'u-admin', decision: 'keep' },
          { userId: 'u-doc', decision: 'keep' },
          { userId: 'u-nurse', decision: 'keep' },
        ],
      }),
    )
    expect(
      await screen.findByText(fmt(S.settings.entitlementReviewRecorded, { kept: 3, removed: 0 })),
    ).toBeInTheDocument()
    expect(deactivateUser).not.toHaveBeenCalled()
  })

  it('deactivates a removed account before it records the review', async () => {
    await startReview()
    decide('Dr Diallo', 'keep')
    decide('Ibrahim Touré', 'remove')
    fireEvent.click(save())
    await vi.waitFor(() => expect(postEntitlementReview).toHaveBeenCalled())
    expect(deactivateUser).toHaveBeenCalledWith(rt, session, 'u-nurse')
    expect(vi.mocked(deactivateUser).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(postEntitlementReview).mock.invocationCallOrder[0],
    )
  })

  it('records nothing when a removal fails, and says whose', async () => {
    vi.mocked(deactivateUser).mockResolvedValueOnce({ ok: false, reason: 'last-administrator' })
    await startReview()
    decide('Dr Diallo', 'remove')
    decide('Ibrahim Touré', 'keep')
    fireEvent.click(save())
    expect(
      await screen.findByText(fmt(S.settings.entitlementReviewRemoveFailed, { name: 'Dr Diallo' })),
    ).toBeInTheDocument()
    expect(postEntitlementReview).not.toHaveBeenCalled()
  })

  it("shows on each line what the account's access rests on: its last day, its second factor", async () => {
    vi.mocked(listFacilityMfaUsers).mockResolvedValueOnce({
      users: [
        {
          userId: 'u-doc',
          username: 'u-doc',
          name: 'Dr Diallo',
          mfaMode: 'inherit',
          totpEnrolled: true,
          passkeyEnrolled: false,
          lastSuccessfulLoginAt: '2026-11-20T08:15:00.000Z',
        },
      ],
      siteEnabled: true,
      siteMandatory: false,
      serverTime: '2026-11-29T09:00:00.000Z',
    })
    render(<UsersPanel rt={rt} session={session} />)
    await screen.findAllByText(S.settings.mfaEnrolledBadge)
    fireEvent.click(screen.getByRole('button', { name: S.settings.entitlementReviewStart }))
    const review = within(screen.getByRole('table', { name: S.settings.entitlementReviewTitle }))
    expect(review.getByText(S.settings.mfaEnrolledBadge)).toBeInTheDocument()
    expect(
      review.getByText(fmt(S.settings.usersAccessUntil, { date: formatRecordedDate('2099-06-30') })),
    ).toBeInTheDocument()
    expect(
      review.getByText(
        fmt(S.settings.usersLastLogin, {
          when: formatRecordedDateTime('2026-11-20T08:15:00.000Z'),
        }),
      ),
    ).toBeInTheDocument()
  })

  it('asks for a sync when the server holds other accounts than this workstation', async () => {
    vi.mocked(postEntitlementReview).mockRejectedValueOnce(
      new FacilityHttpError(409, 'review.incomplete'),
    )
    await startReview()
    decide('Dr Diallo', 'keep')
    decide('Ibrahim Touré', 'keep')
    fireEvent.click(save())
    expect(await screen.findByText(S.settings.entitlementReviewOutOfSync)).toBeInTheDocument()
  })
})
