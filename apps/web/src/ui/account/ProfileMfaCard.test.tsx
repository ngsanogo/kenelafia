// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { FacilityMfaStatusResponse } from '@kenelafia/api-contract'
import type { Session } from '@/auth/session'
import { S } from '@/i18n'
import { FacilityHttpError } from '@/api/facility'
import { ProfileMfaCard } from './ProfileMfaCard'

/**
 * The person's own two-factor authentication on the profile page. The server enforces
 * every rule (`apps/sync-api/src/mfa/mfa.test.ts`); this proves the card asks for what the server
 * needs — a code at each step — and says why when it cannot be turned off.
 */
const mocks = vi.hoisted(() => ({
  getOwnMfaStatus: vi.fn<(siteId: string) => Promise<unknown>>(),
  setupOwnMfa: vi.fn<(siteId: string, currentCode?: string) => Promise<unknown>>(),
  confirmOwnMfa: vi.fn<(siteId: string, code: string) => Promise<unknown>>(),
  disableOwnMfa: vi.fn<(siteId: string, code: string) => Promise<void>>(),
  saveMfaTrust: vi.fn<(siteId: string, userId: string, token: string) => void>(),
  online: { value: true },
}))

vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getOwnMfaStatus: mocks.getOwnMfaStatus,
  setupOwnMfa: mocks.setupOwnMfa,
  confirmOwnMfa: mocks.confirmOwnMfa,
  disableOwnMfa: mocks.disableOwnMfa,
}))
vi.mock('@/auth/mfaTrust', () => ({ saveMfaTrust: mocks.saveMfaTrust }))
vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadSyncToken: () => (mocks.online.value ? 'device-token' : null),
  loadPersonSession: () => (mocks.online.value ? 'person-session' : null),
}))

const session = { user: { id: 'u1' }, ctx: { siteId: 'site-1' } } as unknown as Session
const SECRET = 'JBSWY3DPEHPK3PXP'

function status(over: Partial<FacilityMfaStatusResponse>): FacilityMfaStatusResponse {
  return {
    enrolled: false,
    mfaMode: 'inherit',
    siteEnabled: false,
    requiredBy: null,
    serverTime: new Date().toISOString(),
    ...over,
  }
}

function typeAndSubmit(code: string, button: string): void {
  fireEvent.change(screen.getByLabelText(S.mfa.codeLabel), { target: { value: code } })
  fireEvent.click(screen.getByRole('button', { name: button }))
}

beforeEach(() => {
  mocks.online.value = true
  for (const fn of [
    mocks.getOwnMfaStatus,
    mocks.setupOwnMfa,
    mocks.confirmOwnMfa,
    mocks.disableOwnMfa,
    mocks.saveMfaTrust,
  ]) {
    fn.mockReset()
  }
})
afterEach(() => cleanup())

describe('ProfileMfaCard', () => {
  it('says the server is needed when this workstation has no server session', async () => {
    mocks.online.value = false
    render(<ProfileMfaCard session={session} />)
    expect(await screen.findByText(S.mfa.offline)).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
    expect(mocks.getOwnMfaStatus).not.toHaveBeenCalled()
  })

  it('sets up an authenticator: QR code, secret, then a confirmed code remembers this workstation', async () => {
    mocks.getOwnMfaStatus
      .mockResolvedValueOnce(status({}))
      .mockResolvedValueOnce(status({ enrolled: true }))
    mocks.setupOwnMfa.mockResolvedValue({
      totpSecret: SECRET,
      otpauthUrl: `otpauth://totp/Kenelafia%3Aawa?secret=${SECRET}`,
      expiresAt: new Date().toISOString(),
      serverTime: new Date().toISOString(),
    })
    render(<ProfileMfaCard session={session} />)
    expect(await screen.findByText(S.mfa.statusInactive)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: S.security.mfaEnrollSelf }))
    expect(await screen.findByRole('img', { name: S.mfa.qrLabel })).toBeInTheDocument()
    expect(screen.getByTestId('mfa-secret')).toHaveTextContent('JBSW Y3DP EHPK 3PXP')
    expect(screen.getByText(S.security.mfaSecretOnce)).toBeInTheDocument()
    expect(mocks.setupOwnMfa).toHaveBeenCalledWith('site-1')

    mocks.confirmOwnMfa.mockRejectedValueOnce(new FacilityHttpError(401, 'auth.mfa_invalid'))
    typeAndSubmit('000000', S.security.mfaConfirm)
    expect(await screen.findByText(S.mfa.errors['auth.mfa_invalid'])).toBeInTheDocument()

    mocks.confirmOwnMfa.mockResolvedValueOnce({ mfaTrustToken: 'trust-1', serverTime: '' })
    typeAndSubmit('123456', S.security.mfaConfirm)
    expect(await screen.findByText(S.mfa.confirmed)).toBeInTheDocument()
    expect(mocks.confirmOwnMfa).toHaveBeenLastCalledWith('site-1', '123456')
    expect(mocks.saveMfaTrust).toHaveBeenCalledWith('site-1', 'u1', 'trust-1')
    expect(await screen.findByText(S.mfa.statusActive)).toBeInTheDocument()
  })

  it('takes a code from the current authenticator before replacing it', async () => {
    mocks.getOwnMfaStatus.mockResolvedValue(status({ enrolled: true }))
    mocks.setupOwnMfa.mockResolvedValue({
      totpSecret: SECRET,
      otpauthUrl: `otpauth://totp/Kenelafia%3Aawa?secret=${SECRET}`,
      expiresAt: new Date().toISOString(),
      serverTime: new Date().toISOString(),
    })
    render(<ProfileMfaCard session={session} />)
    fireEvent.click(await screen.findByRole('button', { name: S.mfa.replace }))
    expect(screen.getByText(S.mfa.currentCodeHint)).toBeInTheDocument()
    typeAndSubmit('654321', S.mfa.continue)
    expect(await screen.findByRole('img', { name: S.mfa.qrLabel })).toBeInTheDocument()
    expect(mocks.setupOwnMfa).toHaveBeenCalledWith('site-1', '654321')
  })

  it('explains why it cannot be turned off when the facility or an administrator requires it', async () => {
    mocks.getOwnMfaStatus.mockResolvedValueOnce(
      status({ enrolled: true, siteEnabled: true, requiredBy: 'site' }),
    )
    render(<ProfileMfaCard session={session} />)
    expect(await screen.findByText(S.mfa.requiredBySite)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.security.mfaDisableSelf })).toBeNull()
    cleanup()

    mocks.getOwnMfaStatus.mockResolvedValueOnce(
      status({ enrolled: true, mfaMode: 'required', requiredBy: 'administrator' }),
    )
    render(<ProfileMfaCard session={session} />)
    expect(await screen.findByText(S.mfa.requiredByAdmin)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.security.mfaDisableSelf })).toBeNull()
  })

  it('turns it off only with a code, and names a refusal', async () => {
    mocks.getOwnMfaStatus
      .mockResolvedValueOnce(status({ enrolled: true }))
      .mockResolvedValueOnce(status({ enrolled: false }))
    render(<ProfileMfaCard session={session} />)
    fireEvent.click(await screen.findByRole('button', { name: S.security.mfaDisableSelf }))
    expect(screen.getByText(S.mfa.disableHint)).toBeInTheDocument()

    mocks.disableOwnMfa.mockRejectedValueOnce(new FacilityHttpError(403, 'security.mfa_admin_required'))
    typeAndSubmit('111111', S.security.mfaDisableSelf)
    expect(await screen.findByText(S.mfa.errors['security.mfa_admin_required'])).toBeInTheDocument()

    mocks.disableOwnMfa.mockResolvedValueOnce(undefined)
    typeAndSubmit('222222', S.security.mfaDisableSelf)
    expect(await screen.findByText(S.mfa.disabled)).toBeInTheDocument()
    await waitFor(() => expect(mocks.disableOwnMfa).toHaveBeenLastCalledWith('site-1', '222222'))
    expect(await screen.findByText(S.mfa.statusInactive)).toBeInTheDocument()
  })
})
