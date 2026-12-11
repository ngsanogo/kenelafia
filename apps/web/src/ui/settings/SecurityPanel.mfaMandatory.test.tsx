// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { patchFacilitySecurity } from '@/api/facility'
import { updateSiteSettings } from '@/repo/siteSettings'
import { SecurityPanel } from './SecurityPanel'

vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/config')>()),
  loadSyncToken: () => 'device-token',
}))
vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/facility')>()),
  patchFacilitySecurity: vi.fn(async () => ({
    security: {
      recoveryKeyEnabled: true,
      mfaNewDeviceEnabled: true,
      mfaMandatory: true,
      inactiveAccountDays: 0,
    },
  })),
}))
vi.mock('@/repo/siteSettings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/siteSettings')>()),
  updateSiteSettings: vi.fn(async (_db: unknown, patch: Record<string, unknown>) => ({
    siteId: 'site-a',
    ...patch,
  })),
}))

const site = {
  siteId: 'site-a',
  security: {
    recoveryKeyEnabled: true,
    mfaNewDeviceEnabled: false,
    mfaMandatory: false,
    inactiveAccountDays: 0,
  },
} as SiteSingleton
const rt = { db: {}, device: { deviceId: 'this-workstation' } } as unknown as AppRuntime
const admin = {
  user: { id: 'u-admin', role: 'ItAdmin', name: 'Admin' },
  ctx: { siteId: 'site-a', deviceId: 'this-workstation', userId: 'u-admin', role: 'ItAdmin' },
} as unknown as Session

describe('mandatory two-factor authentication toggle', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('sends the mandate to the server and keeps the facility check on with it', async () => {
    const onSiteUpdated = vi.fn()
    render(<SecurityPanel rt={rt} site={site} session={admin} onSiteUpdated={onSiteUpdated} />)
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'Rendre l’authentification à deux facteurs obligatoire pour tous les comptes',
      }),
    )
    await vi.waitFor(() =>
      expect(patchFacilitySecurity).toHaveBeenCalledWith('site-a', { mfaMandatory: true }),
    )
    await vi.waitFor(() => expect(onSiteUpdated).toHaveBeenCalled())
    expect(updateSiteSettings).toHaveBeenCalledWith(
      expect.anything(),
      {
        security: {
          recoveryKeyEnabled: true,
          mfaNewDeviceEnabled: true,
          mfaMandatory: true,
          inactiveAccountDays: 0,
        },
      },
      'ItAdmin',
    )
  })
})

/**
 * A missing local security rule must show the facility default (`DEFAULT_SITE_SECURITY`: MFA on and
 * mandatory), not unchecked boxes.
 */
describe('the facility rules the panel shows', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  const checkbox = (name: string) => screen.getByRole('checkbox', { name })
  const NEW_DEVICE = 'Exiger l’authentification à deux facteurs sur un nouveau poste'
  const MANDATORY = 'Rendre l’authentification à deux facteurs obligatoire pour tous les comptes'

  it('shows the facility default — two-factor on and mandatory — when this workstation stored no rule', () => {
    const bare = { siteId: 'site-a' } as SiteSingleton
    render(<SecurityPanel rt={rt} site={bare} session={admin} onSiteUpdated={vi.fn()} />)
    expect(checkbox(NEW_DEVICE)).toBeChecked()
    expect(checkbox(MANDATORY)).toBeChecked()
  })

  it('keeps the rules the server answered, not a local guess', async () => {
    vi.mocked(patchFacilitySecurity).mockResolvedValueOnce({
      security: {
        recoveryKeyEnabled: false,
        mfaNewDeviceEnabled: true,
        mfaMandatory: true,
        inactiveAccountDays: 0,
      },
    })
    const onSiteUpdated = vi.fn()
    render(<SecurityPanel rt={rt} site={site} session={admin} onSiteUpdated={onSiteUpdated} />)
    fireEvent.click(checkbox('Activer la clé de récupération'))
    await vi.waitFor(() => expect(onSiteUpdated).toHaveBeenCalled())
    expect(patchFacilitySecurity).toHaveBeenCalledWith('site-a', { recoveryKeyEnabled: false })
    expect(updateSiteSettings).toHaveBeenCalledWith(
      expect.anything(),
      {
        security: {
          recoveryKeyEnabled: false,
          mfaNewDeviceEnabled: true,
          mfaMandatory: true,
          inactiveAccountDays: 0,
        },
      },
      'ItAdmin',
    )
  })
})
