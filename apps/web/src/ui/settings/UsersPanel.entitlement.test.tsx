// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { S } from '@/i18n'
import { downloadEntitlementReview, fetchEntitlementReview } from '@/api/facility'
import { downloadBlob } from '@/ui/common/download'
import { UsersPanel } from './UsersPanel'

vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/config')>()),
  loadSyncToken: () => 'device-token',
}))
vi.mock('@/app/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/runtime')>()),
  loadSite: vi.fn(async () => ({ siteId: 'site-a' })),
}))
vi.mock('@/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/session')>()),
  listActiveUsers: vi.fn(async () => []),
  listInactiveUsers: vi.fn(async () => []),
  sessionCan: () => true,
}))
vi.mock('@/auth/userPolicy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/userPolicy')>()),
  activeUserPolicyIds: vi.fn(async () => new Set<string>()),
}))
vi.mock('@/ui/common/download', () => ({ downloadBlob: vi.fn(), downloadTextFile: vi.fn() }))
vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/facility')>()),
  fetchEntitlementReview: vi.fn(async () => ({ latest: null })),
  listFacilityMfaUsers: vi.fn(async () => ({ users: [], siteEnabled: false, siteMandatory: false })),
  downloadEntitlementReview: vi.fn(async () => new Blob(['csv'])),
}))

const rt = { db: {} } as unknown as AppRuntime
const session = {
  user: { id: 'u1', role: 'ItAdmin', name: 'Admin' },
  ctx: { siteId: 'site-a', deviceId: 'd', userId: 'u1', role: 'ItAdmin' },
} as unknown as Session

describe('entitlement review in Settings', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('says the review is overdue when none was ever recorded', async () => {
    render(<UsersPanel rt={rt} session={session} />)
    expect(await screen.findByText(S.settings.entitlementReviewOverdue)).toBeInTheDocument()
  })

  it('does not nag when the last review is recent', async () => {
    vi.mocked(fetchEntitlementReview).mockResolvedValueOnce({
      latest: {
        reviewId: 'r',
        reviewedBy: 'u1',
        reviewedAt: new Date().toISOString(),
        subjectUserIds: [],
        removedUserIds: [],
      },
    })
    render(<UsersPanel rt={rt} session={session} />)
    await screen.findByText(S.settings.entitlementReviewTitle)
    await vi.waitFor(() =>
      expect(screen.queryByText(S.settings.entitlementReviewOverdue)).not.toBeInTheDocument(),
    )
  })

  it('downloads the roster as CSV from the server', async () => {
    render(<UsersPanel rt={rt} session={session} />)
    fireEvent.click(await screen.findByRole('button', { name: S.settings.entitlementReviewDownloadCsv }))
    await vi.waitFor(() => expect(downloadEntitlementReview).toHaveBeenCalledWith('site-a', 'csv'))
    await vi.waitFor(() =>
      expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), 'entitlement-review.csv'),
    )
  })
})
