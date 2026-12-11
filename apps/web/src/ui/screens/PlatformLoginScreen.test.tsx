// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'

const platformLogin = vi.hoisted(() => vi.fn())
const completePlatformMfa = vi.hoisted(() => vi.fn())
vi.mock('@/api/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/platform')>()),
  platformLogin,
  completePlatformMfa,
}))

import { PlatformHttpError, PlatformMfaChallenge } from '@/api/platform'
import { PlatformLoginScreen } from './PlatformLoginScreen'

afterEach(() => {
  cleanup()
  platformLogin.mockReset()
  completePlatformMfa.mockReset()
})

function fillCredentials(): void {
  fireEvent.change(
    screen.getByLabelText(new RegExp(`^${S.platform.login.username}`), { selector: 'input' }),
    { target: { value: 'platform' } },
  )
  fireEvent.change(
    screen.getByLabelText(new RegExp(`^${S.platform.login.password}`), { selector: 'input' }),
    { target: { value: 'DemoPlatformOp2026!xx' } },
  )
}

describe('PlatformLoginScreen', () => {
  it('says the identifier or password is wrong when the server refuses them', async () => {
    platformLogin.mockRejectedValue(new PlatformHttpError(401, 'auth.invalid_credentials'))
    render(<PlatformLoginScreen onLoggedIn={() => {}} />)

    fillCredentials()
    fireEvent.click(screen.getByRole('button', { name: S.platform.login.submit }))

    expect(await screen.findByText(S.platform.login.errors.invalid_credentials)).toBeInTheDocument()
  })

  it('says the server is unreachable when it cannot be reached', async () => {
    platformLogin.mockRejectedValue(new TypeError('offline'))
    render(<PlatformLoginScreen onLoggedIn={() => {}} />)

    fillCredentials()
    fireEvent.click(screen.getByRole('button', { name: S.platform.login.submit }))

    expect(await screen.findByText(S.platform.login.errors.request_failed)).toBeInTheDocument()
  })

  it('shows platform enroll copy then completes MFA', async () => {
    const onLoggedIn = vi.fn()
    platformLogin.mockRejectedValue(
      new PlatformMfaChallenge(
        'auth.mfa_enrollment_required',
        'ticket-enroll',
        'otpauth://totp/Kenelafia%20Platform:platform?secret=ABC',
        'ABCDEFGH',
      ),
    )
    completePlatformMfa.mockResolvedValue({
      token: 'tok',
      username: 'platform',
      expiresAt: '2099-01-01T00:00:00Z',
    })
    render(<PlatformLoginScreen onLoggedIn={onLoggedIn} />)

    fillCredentials()
    fireEvent.click(screen.getByRole('button', { name: S.platform.login.submit }))

    expect(await screen.findByText(S.platform.login.mfaEnrollTitle)).toBeInTheDocument()
    expect(screen.getByText(S.platform.login.mfaEnrollHint)).toBeInTheDocument()

    fireEvent.change(
      screen.getByLabelText(new RegExp(`^${S.platform.login.mfaCode}`), { selector: 'input' }),
      { target: { value: '123456' } },
    )
    fireEvent.click(screen.getByRole('button', { name: S.platform.login.mfaSubmit }))

    await waitFor(() => expect(completePlatformMfa).toHaveBeenCalledWith('ticket-enroll', '123456'))
    await waitFor(() => expect(onLoggedIn).toHaveBeenCalled())
  })

  it('shows platform verify copy when MFA is already enrolled', async () => {
    platformLogin.mockRejectedValue(new PlatformMfaChallenge('auth.mfa_required', 'ticket-verify'))
    render(<PlatformLoginScreen onLoggedIn={() => {}} />)

    fillCredentials()
    fireEvent.click(screen.getByRole('button', { name: S.platform.login.submit }))

    expect(await screen.findByText(S.platform.login.mfaTitle)).toBeInTheDocument()
    expect(screen.getByText(S.platform.login.mfaHint)).toBeInTheDocument()
  })
})
