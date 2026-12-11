// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { User } from '@kenelafia/domain/entities'
import type { FacilityMfaUserSummary } from '@kenelafia/api-contract'
import { S, fmt } from '@/i18n'
import { FacilityHttpError, listFacilityMfaUsers, reopenFacilityUser } from '@/api/facility'
import { UsersPanel } from './UsersPanel'

vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/config')>()),
  loadSyncToken: () => 'device-token',
}))
vi.mock('@/app/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/runtime')>()),
  loadSite: vi.fn(async () => ({ siteId: 'site-a' })),
}))
const people = [
  { id: 'u-doc', kind: 'User', name: 'Dr Diallo', username: 'medecin', role: 'Physician' },
  { id: 'u-desk', kind: 'User', name: 'Awa Traoré', username: 'secretaire', role: 'MedicalSecretary' },
] as unknown as User[]
vi.mock('@/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/session')>()),
  listActiveUsers: vi.fn(async () => people),
  listInactiveUsers: vi.fn(async () => []),
  sessionCan: () => true,
}))
vi.mock('@/auth/userPolicy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/userPolicy')>()),
  activeUserPolicyIds: vi.fn(async () => new Set<string>()),
}))
vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/facility')>()),
  fetchEntitlementReview: vi.fn(async () => ({ latest: null })),
  listFacilityMfaUsers: vi.fn(),
  reopenFacilityUser: vi.fn(),
}))

const rt = { db: {} } as unknown as AppRuntime
const admin = {
  user: { id: 'u-admin', role: 'ItAdmin', name: 'Admin', username: 'admin' },
  ctx: { siteId: 'site-a', deviceId: 'd', userId: 'u-admin', role: 'ItAdmin' },
} as unknown as Session

function summary(userId: string, idle: boolean): FacilityMfaUserSummary {
  return {
    userId,
    username: userId,
    name: userId,
    mfaMode: 'inherit',
    totpEnrolled: false,
    passkeyEnrolled: false,
    lastSuccessfulLoginAt: '2026-07-01T08:00:00.000Z',
    idle,
  }
}

const REOPEN_DIALLO = `${S.settings.usersReopen} — Dr Diallo`

describe('an account closed for inactivity, on the roster', () => {
  beforeEach(() => {
    vi.mocked(listFacilityMfaUsers).mockResolvedValue({
      users: [summary('u-doc', true), summary('u-desk', false)],
      siteEnabled: true,
      siteMandatory: false,
      serverTime: '2026-11-30T09:00:00.000Z',
    })
  })
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('marks it and offers to reopen it, and only it', async () => {
    render(<UsersPanel rt={rt} session={admin} />)

    expect(await screen.findByRole('button', { name: REOPEN_DIALLO })).toBeInTheDocument()
    expect(screen.getAllByText(S.settings.usersIdle)).toHaveLength(1)
    expect(
      screen.queryByRole('button', { name: `${S.settings.usersReopen} — Awa Traoré` }),
    ).not.toBeInTheDocument()
  })

  it('reopens it, says so, and takes the mark away', async () => {
    vi.mocked(reopenFacilityUser).mockResolvedValue()
    render(<UsersPanel rt={rt} session={admin} />)

    fireEvent.click(await screen.findByRole('button', { name: REOPEN_DIALLO }))

    expect(
      await screen.findByText(fmt(S.settings.usersReopened, { name: 'Dr Diallo' })),
    ).toBeInTheDocument()
    expect(reopenFacilityUser).toHaveBeenCalledWith('site-a', 'u-doc')
    expect(screen.queryByText(S.settings.usersIdle)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: REOPEN_DIALLO })).not.toBeInTheDocument()
  })

  it('keeps the mark and says why when the server refuses', async () => {
    vi.mocked(reopenFacilityUser).mockRejectedValue(new FacilityHttpError(404, 'user.not_found'))
    render(<UsersPanel rt={rt} session={admin} />)

    fireEvent.click(await screen.findByRole('button', { name: REOPEN_DIALLO }))

    expect(await screen.findByText(S.mfa.errors['user.not_found'])).toBeInTheDocument()
    expect(screen.getByText(S.settings.usersIdle)).toBeInTheDocument()
  })
})
