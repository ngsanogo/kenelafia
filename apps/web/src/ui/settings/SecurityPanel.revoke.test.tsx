// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { listFacilityDevices, revokeFacilityDevice } from '@/api/facility'
import { SecurityPanel } from './SecurityPanel'

vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/config')>()),
  loadSyncToken: () => 'device-token',
}))
vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/facility')>()),
  listFacilityDevices: vi.fn(async () => ({
    devices: [
      {
        deviceId: 'tablet-1',
        label: 'Tablette accueil',
        enrolledAt: '2026-10-01T08:00:00Z',
        lastSyncAt: null,
      },
    ],
    serverTime: '2026-10-05T08:00:00Z',
  })),
  revokeFacilityDevice: vi.fn(async () => ({ ok: true })),
}))

const site = {
  siteId: 'site-a',
  security: { recoveryKeyEnabled: false, mfaNewDeviceEnabled: false },
} as SiteSingleton
const rt = { device: { deviceId: 'this-workstation' } } as unknown as AppRuntime
const admin = {
  user: { id: 'u-admin', role: 'ItAdmin', name: 'Admin' },
  ctx: { siteId: 'site-a', deviceId: 'this-workstation', userId: 'u-admin', role: 'ItAdmin' },
} as unknown as Session

describe('revoking a workstation (SEC-04)', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  })

  async function openDevices(): Promise<HTMLElement> {
    render(<SecurityPanel rt={rt} site={site} session={admin} onSiteUpdated={() => {}} />)
    const refresh = screen.getByRole('button', { name: 'Actualiser la liste' })
    fireEvent.pointerDown(refresh)
    fireEvent.pointerUp(refresh)
    fireEvent.click(refresh)
    expect(await screen.findByText(/Tablette accueil/)).toBeInTheDocument()
    expect(listFacilityDevices).toHaveBeenCalled()
    return screen.getByRole('button', { name: 'Révoquer' })
  }

  it('says that the workstation will erase what it holds, and revokes nothing when the person declines', async () => {
    const asked = vi.fn(() => false)
    vi.stubGlobal('confirm', asked)
    fireEvent.click(await openDevices())
    await vi.waitFor(() => expect(asked).toHaveBeenCalled())
    expect(String((asked.mock.calls[0] as unknown[])[0])).toMatch(/effacera les dossiers/)
    expect(revokeFacilityDevice).not.toHaveBeenCalled()
  })

  it('revokes once the person confirms', async () => {
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    )
    fireEvent.click(await openDevices())
    await vi.waitFor(() => expect(revokeFacilityDevice).toHaveBeenCalledWith('site-a', 'tablet-1'))
  })
})
