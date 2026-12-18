// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { patchFacilitySecurity } from '@/api/facility'
import { updateSiteSettings } from '@/repo/siteSettings'
import { S } from '@/i18n'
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
      inactiveAccountDays: 90,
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
    mfaNewDeviceEnabled: true,
    mfaMandatory: true,
    inactiveAccountDays: 0,
  },
} as SiteSingleton
const rt = { db: {}, device: { deviceId: 'this-workstation' } } as unknown as AppRuntime
const admin = {
  user: { id: 'u-admin', role: 'ItAdmin', name: 'Admin' },
  ctx: { siteId: 'site-a', deviceId: 'this-workstation', userId: 'u-admin', role: 'ItAdmin' },
} as unknown as Session

describe('idle-account cut-off field', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('sends inactiveAccountDays to the server and keeps the facility check on with it', async () => {
    const onSiteUpdated = vi.fn()
    render(<SecurityPanel rt={rt} site={site} session={admin} onSiteUpdated={onSiteUpdated} />)
    const field = screen.getByLabelText(S.security.idleDaysLabel)
    fireEvent.change(field, { target: { value: '90' } })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await vi.waitFor(() =>
      expect(patchFacilitySecurity).toHaveBeenCalledWith('site-a', { inactiveAccountDays: 90 }),
    )
    await vi.waitFor(() => expect(onSiteUpdated).toHaveBeenCalled())
    expect(updateSiteSettings).toHaveBeenCalledWith(
      expect.anything(),
      {
        security: {
          recoveryKeyEnabled: true,
          mfaNewDeviceEnabled: true,
          mfaMandatory: true,
          inactiveAccountDays: 90,
        },
      },
      'ItAdmin',
    )
  })

  it('reads a grouped thousand as a thousand days, never as one', async () => {
    render(<SecurityPanel rt={rt} site={site} session={admin} onSiteUpdated={vi.fn()} />)
    fireEvent.change(screen.getByLabelText(S.security.idleDaysLabel), { target: { value: '1.000' } })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await vi.waitFor(() =>
      expect(patchFacilitySecurity).toHaveBeenCalledWith('site-a', { inactiveAccountDays: 1_000 }),
    )
  })

  it('refuses a non-integer without calling the server', async () => {
    render(<SecurityPanel rt={rt} site={site} session={admin} onSiteUpdated={vi.fn()} />)
    fireEvent.change(screen.getByLabelText(S.security.idleDaysLabel), { target: { value: '1.5' } })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    expect(await screen.findByText(S.security.idleDaysInvalid)).toBeInTheDocument()
    expect(patchFacilitySecurity).not.toHaveBeenCalled()
  })
})
