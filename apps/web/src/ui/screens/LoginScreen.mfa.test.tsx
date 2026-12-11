// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import { S } from '@/i18n'
import {
  FacilityLoginError,
  FacilityMfaChallenge,
  type FacilitySessionResult,
} from '@/auth/facilitySession'
import { LoginScreen } from './LoginScreen'

/**
 * MFA step as the person sees it (enrol QR/secret, locked password, back). Server refusals are in
 * `apps/sync-api/src/mfa/mfa.test.ts`; this file pins screen behaviour only.
 */
const mocks = vi.hoisted(() => ({
  loginWithFacility: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  finishFacilityMfa: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}))

vi.mock('@/auth/facilitySession', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loginWithFacility: mocks.loginWithFacility,
  finishFacilityMfa: mocks.finishFacilityMfa,
}))
vi.mock('@/app/platformRouting', () => ({ requiresPlatformProvisioning: () => true }))
vi.mock('@/repo/accessLog', () => ({ logAccessBestEffort: () => undefined }))

const rt = {
  db: {},
  device: { deviceId: 'dev-1' },
  keyProvider: { setDek: vi.fn() },
} as unknown as AppRuntime
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DP'
const OTPAUTH = `otpauth://totp/Kenelafia%3Aawa?secret=${SECRET}&issuer=Kenelafia`
const PASSWORD = 'Secret2026!'
const result = {
  site: { siteId: 'site-1', name: 'Cabinet' },
  auth: { session: {} },
} as unknown as FacilitySessionResult

function usernameInput(): HTMLElement {
  return screen.getByLabelText(/^identifiant$/i)
}
function passwordInput(): HTMLElement {
  return screen.getByLabelText(/^mot de passe$/i)
}

function signIn(): void {
  fireEvent.change(usernameInput(), { target: { value: 'awa' } })
  fireEvent.change(passwordInput(), { target: { value: PASSWORD } })
  fireEvent.click(screen.getByRole('button', { name: S.login.submit }))
}

function typeCode(code: string): void {
  fireEvent.change(screen.getByLabelText(S.login.mfaCode), { target: { value: code } })
  fireEvent.click(screen.getByRole('button', { name: S.login.mfaSubmit }))
}

beforeEach(() => {
  mocks.loginWithFacility.mockReset()
  mocks.finishFacilityMfa.mockReset()
})
afterEach(() => cleanup())

describe('LoginScreen — second factor', () => {
  it('enrols with a QR code and the secret, keeps the ticket on a wrong code, then signs in', async () => {
    mocks.loginWithFacility.mockRejectedValue(
      new FacilityMfaChallenge('auth.mfa_enrollment_required', 'ticket-1', OTPAUTH, SECRET),
    )
    const onBootstrap = vi.fn()
    render(<LoginScreen rt={rt} site={null} onLogin={vi.fn()} onBootstrap={onBootstrap} />)
    signIn()

    expect(await screen.findByText(S.login.mfaEnrollTitle)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: S.mfa.qrLabel })).toBeInTheDocument()
    expect(screen.getByTestId('mfa-secret')).toHaveTextContent('JBSW Y3DP EHPK 3PXP JBSW Y3DP')
    // Password from step 1 seals the workstation; fields stay locked through MFA.
    expect(usernameInput()).toBeDisabled()
    expect(passwordInput()).toBeDisabled()

    mocks.finishFacilityMfa.mockRejectedValueOnce(new FacilityLoginError('auth.mfa_invalid'))
    typeCode('123456')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      S.login.facilityErrors['auth.mfa_invalid'],
    )
    // Wrong code keeps the same ticket; do not bounce to step 1.
    expect(screen.getByLabelText(S.login.mfaCode)).toHaveValue('')
    expect(passwordInput()).toBeDisabled()

    mocks.finishFacilityMfa.mockResolvedValueOnce(result)
    typeCode('654321')
    await waitFor(() => expect(onBootstrap).toHaveBeenCalledWith(result.site, result.auth))
    expect(mocks.finishFacilityMfa).toHaveBeenLastCalledWith(rt, PASSWORD, 'ticket-1', '654321')
  })

  it('goes back to the first step when the ticket is dead, instead of keeping it', async () => {
    mocks.loginWithFacility.mockRejectedValue(new FacilityMfaChallenge('auth.mfa_required', 'ticket-2'))
    render(<LoginScreen rt={rt} site={null} onLogin={vi.fn()} onBootstrap={vi.fn()} />)
    signIn()
    expect(await screen.findByLabelText(S.login.mfaCode)).toBeInTheDocument()
    expect(screen.getByText(S.login.mfaTitle)).toBeInTheDocument()
    expect(screen.queryByTestId('mfa-secret')).toBeNull()

    mocks.finishFacilityMfa.mockRejectedValueOnce(new FacilityLoginError('auth.mfa_ticket_invalid'))
    typeCode('111111')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      S.login.facilityErrors['auth.mfa_ticket_invalid'],
    )
    expect(screen.queryByLabelText(S.login.mfaCode)).toBeNull()
    expect(usernameInput()).toBeEnabled()
    expect(usernameInput()).toHaveValue('awa')
    expect(passwordInput()).toHaveValue('')

    // Dead ticket: next sign-in must request a fresh ticket from the server.
    signIn()
    await waitFor(() => expect(mocks.loginWithFacility).toHaveBeenCalledTimes(2))
  })

  it('names a person locked out of codes and starts over', async () => {
    mocks.loginWithFacility.mockRejectedValue(new FacilityMfaChallenge('auth.mfa_required', 'ticket-3'))
    render(<LoginScreen rt={rt} site={null} onLogin={vi.fn()} onBootstrap={vi.fn()} />)
    signIn()
    await screen.findByLabelText(S.login.mfaCode)
    mocks.finishFacilityMfa.mockRejectedValueOnce(new FacilityLoginError('auth.mfa_locked'))
    typeCode('222222')
    expect(await screen.findByRole('alert')).toHaveTextContent(S.login.facilityErrors['auth.mfa_locked'])
    expect(passwordInput()).toBeEnabled()
  })

  it('offers a way back to the username and password', async () => {
    mocks.loginWithFacility.mockRejectedValue(new FacilityMfaChallenge('auth.mfa_required', 'ticket-4'))
    render(<LoginScreen rt={rt} site={null} onLogin={vi.fn()} onBootstrap={vi.fn()} />)
    signIn()
    await screen.findByLabelText(S.login.mfaCode)
    fireEvent.click(screen.getByRole('button', { name: S.login.mfaBack }))
    expect(screen.queryByLabelText(S.login.mfaCode)).toBeNull()
    expect(passwordInput()).toBeEnabled()
    expect(passwordInput()).toHaveValue('')
    expect(mocks.finishFacilityMfa).not.toHaveBeenCalled()
  })

  it('does not send a code that is not six digits', async () => {
    mocks.loginWithFacility.mockRejectedValue(new FacilityMfaChallenge('auth.mfa_required', 'ticket-5'))
    render(<LoginScreen rt={rt} site={null} onLogin={vi.fn()} onBootstrap={vi.fn()} />)
    signIn()
    await screen.findByLabelText(S.login.mfaCode)
    fireEvent.change(screen.getByLabelText(S.login.mfaCode), { target: { value: '12a4' } })
    expect(screen.getByLabelText(S.login.mfaCode)).toHaveValue('124')
    expect(screen.getByRole('button', { name: S.login.mfaSubmit })).toBeDisabled()
  })
})
