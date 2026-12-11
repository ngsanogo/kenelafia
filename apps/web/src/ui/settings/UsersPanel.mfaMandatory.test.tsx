// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { User } from '@kenelafia/domain/entities'
import type { FacilityMfaUsersResponse, MfaMode } from '@kenelafia/api-contract'
import { S, fmt } from '@/i18n'
import { listFacilityMfaUsers } from '@/api/facility'
import { UsersPanel } from './UsersPanel'

vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/config')>()),
  loadSyncToken: () => 'device-token',
}))
vi.mock('@/app/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/runtime')>()),
  loadSite: vi.fn(async () => ({ siteId: 'site-a' })),
}))
const colleague = {
  id: 'u-doc',
  kind: 'User',
  name: 'Dr Diallo',
  username: 'medecin',
  role: 'Physician',
} as unknown as User
vi.mock('@/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/session')>()),
  listActiveUsers: vi.fn(async () => [colleague]),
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
}))

const rt = { db: {} } as unknown as AppRuntime
const admin = {
  user: { id: 'u-admin', role: 'ItAdmin', name: 'Admin' },
  ctx: { siteId: 'site-a', deviceId: 'd', userId: 'u-admin', role: 'ItAdmin' },
} as unknown as Session

function facility(siteMandatory: boolean, mfaMode: MfaMode): FacilityMfaUsersResponse {
  return {
    users: [
      {
        userId: 'u-doc',
        username: 'medecin',
        name: 'Dr Diallo',
        mfaMode,
        totpEnrolled: false,
        passkeyEnrolled: false,
        lastSuccessfulLoginAt: null,
      },
    ],
    siteEnabled: true,
    siteMandatory,
    serverTime: '2026-10-14T09:00:00.000Z',
  }
}

async function modeChoices(): Promise<string[]> {
  const select = await screen.findByRole('combobox', {
    name: fmt(S.settings.mfaMode, { name: 'Dr Diallo' }),
  })
  return within(select)
    .getAllByRole('option')
    .map((o) => o.textContent ?? '')
}

/**
 * Under a facility MFA mandate, the per-account mode must not offer an exemption the mandate
 * overrides.
 */
describe('per-account two-factor choice under a facility mandate', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('does not offer an exemption the mandate overrides', async () => {
    vi.mocked(listFacilityMfaUsers).mockResolvedValue(facility(true, 'inherit'))
    render(<UsersPanel rt={rt} session={admin} />)
    expect(await modeChoices()).toEqual([S.settings.mfaInherit, S.settings.mfaRequired])
  })

  it('says an exemption recorded before the mandate has no effect', async () => {
    vi.mocked(listFacilityMfaUsers).mockResolvedValue(facility(true, 'off'))
    render(<UsersPanel rt={rt} session={admin} />)
    expect(await modeChoices()).toEqual([
      S.settings.mfaInherit,
      S.settings.mfaRequired,
      S.settings.mfaOffWhileMandatory,
    ])
    expect(
      screen.getByRole('combobox', { name: fmt(S.settings.mfaMode, { name: 'Dr Diallo' }) }),
    ).toHaveAccessibleDescription(S.settings.mfaMandatoryHint)
  })

  it('offers the exemption when the facility does not mandate the second factor', async () => {
    vi.mocked(listFacilityMfaUsers).mockResolvedValue(facility(false, 'inherit'))
    render(<UsersPanel rt={rt} session={admin} />)
    expect(await modeChoices()).toEqual([
      S.settings.mfaInherit,
      S.settings.mfaRequired,
      S.settings.mfaOff,
    ])
  })
})
