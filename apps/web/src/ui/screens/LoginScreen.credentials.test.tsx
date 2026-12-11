// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { User } from '@kenelafia/domain/entities'
import { LoginScreen } from './LoginScreen'

/**
 * The sign-in screen must answer every credential failure the same way, closing two oracles:
 *
 *   1. `passwordNotConfigured` would otherwise render a distinct message confirming a username
 *      exists. Asserted as "the two rendered texts are equal", not a literal string, so it survives
 *      translation edits and still catches the message being split apart again.
 *   2. Timing: an unknown username must not return before any KDF runs, which would make it
 *      measurably faster to reject than a wrong password.
 */
// `vi.hoisted` rather than a wrapper lambda: the mock factories are hoisted above these
// declarations, and a `(...a: unknown[]) => fn(...a)` shim would erase the argument types the
// assertions below rely on.
const mocks = vi.hoisted(() => ({
  findUserByUsername: vi.fn<(rt: unknown, username: string) => Promise<unknown>>(),
  authenticate: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  verifyPasswordConstantTime: vi.fn<(password: string, stored: unknown) => Promise<boolean>>(),
  recordFailure: vi.fn<(...args: unknown[]) => Promise<{ locked: boolean; remainingMs: number }>>(),
}))

vi.mock('@/auth/session', () => ({
  findUserByUsername: mocks.findUserByUsername,
  authenticate: mocks.authenticate,
  sessionActor: () => ({}),
}))
vi.mock('@kenelafia/api-contract', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  verifyPasswordConstantTime: mocks.verifyPasswordConstantTime,
}))
vi.mock('@/auth/lockout', () => ({
  getLockout: () => Promise.resolve(null),
  lockoutStatus: () => ({ locked: false, remainingMs: 0 }),
  recordFailure: mocks.recordFailure,
  recordSuccess: () => Promise.resolve(undefined),
}))
vi.mock('@/repo/accessLog', () => ({ logAccessBestEffort: () => undefined }))

const { findUserByUsername, authenticate, verifyPasswordConstantTime, recordFailure } = mocks

const site = { siteId: 'site-1', name: 'CSCOM Test' } as unknown as SiteSingleton
const rt = {
  db: {},
  device: { deviceId: 'dev-1' },
  keyProvider: { setDek: vi.fn() },
} as unknown as AppRuntime

const knownUser = {
  id: 'u1',
  kind: 'User',
  name: 'Awa Sagesse',
  username: 'asagesse',
  role: 'Physician',
  passwordHash: { salt: 'x', hash: 'y', iterations: 1 },
} as unknown as User

/** Fill the form and submit; resolve with the error text the screen ends up showing. */
async function signInAndReadError(username: string): Promise<string> {
  render(<LoginScreen rt={rt} site={site} onLogin={vi.fn()} demoMode />)
  fireEvent.change(screen.getByLabelText(/identifiant/i), { target: { value: username } })
  fireEvent.change(screen.getByLabelText(/^mot de passe$/i), { target: { value: 'whatever1' } })
  fireEvent.click(screen.getByRole('button', { name: /se connecter/i }))
  const alert = await waitFor(() => screen.getByRole('alert'))
  return alert.textContent ?? ''
}

describe('LoginScreen — one answer for every credential failure', () => {
  beforeEach(() => {
    // Reset call history AND implementations: each test states its own. Without the reset the
    // last assertion would read calls made by an earlier test and pass for the wrong reason.
    findUserByUsername.mockReset()
    authenticate.mockReset()
    verifyPasswordConstantTime.mockReset()
    verifyPasswordConstantTime.mockResolvedValue(false)
    recordFailure.mockReset()
    recordFailure.mockResolvedValue({ locked: false, remainingMs: 0 })
  })
  afterEach(cleanup)

  it('says the same thing for an unknown username and for a wrong password', async () => {
    findUserByUsername.mockResolvedValue(undefined)
    const unknown = await signInAndReadError('ghost')
    cleanup()

    findUserByUsername.mockResolvedValue(knownUser)
    authenticate.mockResolvedValue(null)
    const wrongPassword = await signInAndReadError('asagesse')

    expect(unknown).not.toBe('')
    expect(unknown).toBe(wrongPassword)
  })

  it('says the same thing again for an account with no local password', async () => {
    // A sentence specific to this branch would confirm the username exists; the shared message
    // carries the guidance instead, so it still reaches the person who needs it without that leak.
    findUserByUsername.mockResolvedValue({ ...knownUser, passwordHash: undefined })
    const noPassword = await signInAndReadError('asagesse')
    cleanup()

    findUserByUsername.mockResolvedValue(knownUser)
    authenticate.mockResolvedValue(null)
    const wrongPassword = await signInAndReadError('asagesse')

    expect(noPassword).toBe(wrongPassword)
  })

  it('burns an equal-cost decoy KDF when the account does not exist', async () => {
    // The message can be identical and the TIMING still leak. Without this, the screen would
    // answer an unknown username in microseconds and a wrong password in a full PBKDF2 — one
    // well-timed probe per username, under the lockout's radar.
    findUserByUsername.mockResolvedValue(undefined)
    await signInAndReadError('ghost')
    expect(verifyPasswordConstantTime).toHaveBeenCalledOnce()
    expect(verifyPasswordConstantTime).toHaveBeenCalledWith('whatever1', null)
  })

  it('does not record a lockout failure for a username that does not exist', async () => {
    // Otherwise the lockout table becomes the oracle the message no longer is: only real accounts
    // would ever start counting down.
    findUserByUsername.mockResolvedValue(undefined)
    await signInAndReadError('ghost')
    expect(recordFailure).not.toHaveBeenCalled()
  })

  it('on a first visit shows identifier and password, not an installation key', () => {
    render(<LoginScreen rt={rt} site={null} onLogin={vi.fn()} />)
    expect(screen.getByLabelText(/identifiant/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/^mot de passe$/i)).toBeInTheDocument()
    expect(screen.queryByLabelText(/cl[eé] d.installation/i)).not.toBeInTheDocument()
  })
})
