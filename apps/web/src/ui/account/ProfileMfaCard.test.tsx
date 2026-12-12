// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { FacilityMfaProof, FacilityMfaStatusResponse } from '@kenelafia/api-contract'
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
  setupOwnMfa: vi.fn<(siteId: string, proof: FacilityMfaProof) => Promise<unknown>>(),
  confirmOwnMfa: vi.fn<(siteId: string, code: string) => Promise<unknown>>(),
  disableOwnMfa: vi.fn<(siteId: string, code: string) => Promise<void>>(),
  listOwnWebAuthnCredentials: vi.fn<(siteId: string) => Promise<unknown>>(),
  beginOwnWebAuthnProof: vi.fn<(siteId: string) => Promise<unknown>>(),
  beginOwnWebAuthnRegistration: vi.fn<(siteId: string, proof: FacilityMfaProof) => Promise<unknown>>(),
  finishOwnWebAuthnRegistration: vi.fn<(siteId: string, input: unknown) => Promise<unknown>>(),
  deleteOwnWebAuthnCredential:
    vi.fn<(siteId: string, credentialId: string, proof: FacilityMfaProof) => Promise<void>>(),
  startAuthentication: vi.fn<(input: unknown) => Promise<unknown>>(),
  startRegistration: vi.fn<(input: unknown) => Promise<unknown>>(),
  saveMfaTrust: vi.fn<(siteId: string, userId: string, token: string) => void>(),
  online: { value: true },
}))

vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getOwnMfaStatus: mocks.getOwnMfaStatus,
  setupOwnMfa: mocks.setupOwnMfa,
  confirmOwnMfa: mocks.confirmOwnMfa,
  disableOwnMfa: mocks.disableOwnMfa,
  listOwnWebAuthnCredentials: mocks.listOwnWebAuthnCredentials,
  beginOwnWebAuthnProof: mocks.beginOwnWebAuthnProof,
  beginOwnWebAuthnRegistration: mocks.beginOwnWebAuthnRegistration,
  finishOwnWebAuthnRegistration: mocks.finishOwnWebAuthnRegistration,
  deleteOwnWebAuthnCredential: mocks.deleteOwnWebAuthnCredential,
}))
vi.mock('@simplewebauthn/browser', () => ({
  startAuthentication: mocks.startAuthentication,
  startRegistration: mocks.startRegistration,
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

/** The passkeys the server lists for the person. */
function holds(credentialIds: string[]): void {
  mocks.listOwnWebAuthnCredentials.mockResolvedValue({
    credentials: credentialIds.map((credentialId) => ({
      credentialId,
      backedUp: false,
      createdAt: '2026-12-01T09:00:00.000Z',
      lastUsedAt: null,
    })),
    serverTime: '',
  })
}

/** The browser unlocks a passkey when the card asks for one; returns the proof it must then send. */
function unlocksPasskey(): FacilityMfaProof {
  const response = { id: 'passkey-1' }
  mocks.beginOwnWebAuthnProof.mockResolvedValue({ options: { challenge: 'prove-1' }, serverTime: '' })
  mocks.startAuthentication.mockResolvedValue(response)
  return { webauthn: { challenge: 'prove-1', response } }
}

function typeAndSubmit(code: string, button: string): void {
  fireEvent.change(screen.getByLabelText(S.mfa.codeLabel), { target: { value: code } })
  fireEvent.click(screen.getByRole('button', { name: button }))
}

beforeEach(() => {
  mocks.online.value = true
  const { online: _online, ...fns } = mocks
  for (const fn of Object.values(fns)) fn.mockReset()
  holds([])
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
    expect(mocks.setupOwnMfa).toHaveBeenCalledWith('site-1', {})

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
    expect(mocks.setupOwnMfa).toHaveBeenCalledWith('site-1', { currentCode: '654321' })
  })

  it('takes a code from the current authenticator before adding a passkey', async () => {
    mocks.getOwnMfaStatus.mockResolvedValue(status({ enrolled: true }))
    mocks.beginOwnWebAuthnRegistration.mockResolvedValue({ options: { challenge: 'reg-1' } })
    mocks.startRegistration.mockResolvedValue({ id: 'new-passkey' })
    render(<ProfileMfaCard session={session} />)
    fireEvent.click(await screen.findByRole('button', { name: S.mfa.passkeyAdd }))
    expect(screen.getByText(S.mfa.currentCodeHint)).toBeInTheDocument()
    expect(mocks.beginOwnWebAuthnRegistration).not.toHaveBeenCalled()

    typeAndSubmit('654321', S.mfa.continue)
    expect(await screen.findByText(S.mfa.passkeyAdded)).toBeInTheDocument()
    expect(mocks.beginOwnWebAuthnRegistration).toHaveBeenCalledWith('site-1', { currentCode: '654321' })
    expect(mocks.finishOwnWebAuthnRegistration).toHaveBeenCalledWith('site-1', {
      challenge: 'reg-1',
      response: { id: 'new-passkey' },
    })
  })

  it('asks for the passkey before it sets up an app or removes a passkey, when there is no app', async () => {
    mocks.getOwnMfaStatus.mockResolvedValue(status({}))
    holds(['passkey-1'])
    const proof = unlocksPasskey()
    mocks.setupOwnMfa.mockResolvedValue({ totpSecret: SECRET, otpauthUrl: '', expiresAt: '' })
    render(<ProfileMfaCard session={session} />)
    // A passkey is a second factor: the account does not read as unprotected.
    expect(await screen.findByText(S.mfa.statusActive)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: S.mfa.passkeyRemove }))
    expect(await screen.findByText(S.mfa.passkeyRemoved)).toBeInTheDocument()
    expect(mocks.deleteOwnWebAuthnCredential).toHaveBeenCalledWith('site-1', 'passkey-1', proof)

    fireEvent.click(screen.getByRole('button', { name: S.security.mfaEnrollSelf }))
    expect(await screen.findByTestId('mfa-secret')).toBeInTheDocument()
    expect(mocks.setupOwnMfa).toHaveBeenCalledWith('site-1', proof)
  })

  it('lets the passkey stand in for the app, for who no longer has the phone', async () => {
    mocks.getOwnMfaStatus.mockResolvedValue(status({ enrolled: true }))
    holds(['passkey-1'])
    const proof = unlocksPasskey()
    mocks.setupOwnMfa.mockResolvedValue({ totpSecret: SECRET, otpauthUrl: '', expiresAt: '' })
    render(<ProfileMfaCard session={session} />)
    fireEvent.click(await screen.findByRole('button', { name: S.mfa.replace }))
    fireEvent.click(await screen.findByRole('button', { name: S.login.mfaPasskey }))
    expect(await screen.findByTestId('mfa-secret')).toBeInTheDocument()
    expect(mocks.setupOwnMfa).toHaveBeenCalledWith('site-1', proof)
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
