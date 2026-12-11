// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { LockOverlay } from './LockOverlay'
import { S, fmt } from '@/i18n'

const unlockSessionWithPassword = vi.hoisted(() => vi.fn())
vi.mock('@/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/session')>()),
  unlockSessionWithPassword,
}))
const lockout = vi.hoisted(() => ({
  getLockout: vi.fn(async () => undefined),
  lockoutStatus: vi.fn(() => ({ locked: false, remainingMs: 0 })),
  recordFailure: vi.fn(async () => ({ locked: false, remainingMs: 0, failed: 1 })),
  recordSuccess: vi.fn(async () => undefined),
}))
vi.mock('@/auth/lockout', () => lockout)
const reprovePersonSession = vi.hoisted(() => vi.fn(async () => true))
vi.mock('@/sync/personSessionRenewal', () => ({ reprovePersonSession }))
import type { Session } from '@/auth/session'
import type { User } from '@kenelafia/domain/entities'
import type { AppRuntime } from '@/app/runtime'

const user = {
  id: 'u1',
  kind: 'User',
  name: 'Awa Sagesse',
  username: 'asagesse',
  role: 'Physician',
  passwordHash: { salt: 'x', hash: 'y', iterations: 1 },
} as unknown as User

const session = {
  user,
  ctx: { siteId: 'site-1', deviceId: 'dev-1', userId: 'u1', role: 'Physician' as const },
} satisfies Session

const rt = { db: {} } as unknown as AppRuntime

describe('LockOverlay (render — lock on inactivity)', () => {
  afterEach(cleanup)

  it('shows the lock dialog with the practitioner name and a password field', () => {
    render(
      <LockOverlay
        rt={rt}
        session={session}
        onUnlock={vi.fn()}
        onSwitchUser={vi.fn()}
        onForceLogout={vi.fn()}
      />,
    )
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByText(/Session verrouillée/i)).toBeInTheDocument()
    expect(screen.getByText(/Awa Sagesse/)).toBeInTheDocument()
    expect(screen.getByLabelText(/^Mot de passe$/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Afficher le mot de passe/i })).toBeInTheDocument()
  })

  it('allows switching user without entering the password (shared workstation)', () => {
    const onSwitchUser = vi.fn()
    render(
      <LockOverlay
        rt={rt}
        session={session}
        onUnlock={vi.fn()}
        onSwitchUser={onSwitchUser}
        onForceLogout={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Changer d’utilisateur/i }))
    expect(onSwitchUser).toHaveBeenCalledOnce()
  })

  it('re-proves the person to the server with the password it just verified', async () => {
    const auth = { session }
    unlockSessionWithPassword.mockResolvedValue({ ok: true, auth })
    reprovePersonSession.mockResolvedValue(true)
    const onUnlock = vi.fn()
    render(
      <LockOverlay
        rt={rt}
        session={session}
        onUnlock={onUnlock}
        onSwitchUser={vi.fn()}
        onForceLogout={vi.fn()}
      />,
    )
    fireEvent.change(screen.getByLabelText(/^Mot de passe$/i), { target: { value: 'correct horse' } })
    fireEvent.click(screen.getByRole('button', { name: /Déverrouiller/i }))
    await waitFor(() => expect(onUnlock).toHaveBeenCalledWith(auth))
    expect(reprovePersonSession).toHaveBeenCalledWith('site-1', {
      username: 'asagesse',
      password: 'correct horse',
    })
  })

  it('signals when local unlock succeeded but the server did not renew the person session', async () => {
    unlockSessionWithPassword.mockResolvedValue({ ok: true, auth: { session } })
    reprovePersonSession.mockResolvedValue(false)
    const onResumed = vi.fn()
    render(
      <LockOverlay
        rt={rt}
        session={session}
        onUnlock={vi.fn()}
        onResumed={onResumed}
        onSwitchUser={vi.fn()}
        onForceLogout={vi.fn()}
      />,
    )
    fireEvent.change(screen.getByLabelText(/^Mot de passe$/i), { target: { value: 'correct horse' } })
    fireEvent.click(screen.getByRole('button', { name: /Déverrouiller/i }))
    await waitFor(() => expect(onResumed).toHaveBeenCalledWith(false))
  })

  /**
   * The screen opens at once; the work behind it — sync, the bookings and the patients' changes —
   * waits for the fresh person session, not the lapsed one the lock held.
   */
  it('resumes the background work only once the server has renewed the person session', async () => {
    unlockSessionWithPassword.mockResolvedValue({ ok: true, auth: { session } })
    let answer!: (restored: boolean) => void
    reprovePersonSession.mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)))
    const onUnlock = vi.fn()
    const onResumed = vi.fn()
    render(
      <LockOverlay
        rt={rt}
        session={session}
        onUnlock={onUnlock}
        onResumed={onResumed}
        onSwitchUser={vi.fn()}
        onForceLogout={vi.fn()}
      />,
    )
    fireEvent.change(screen.getByLabelText(/^Mot de passe$/i), { target: { value: 'correct horse' } })
    fireEvent.click(screen.getByRole('button', { name: /Déverrouiller/i }))
    await waitFor(() => expect(reprovePersonSession).toHaveBeenCalled())
    expect(onUnlock).toHaveBeenCalledOnce()
    expect(onResumed).not.toHaveBeenCalled()

    answer(true)
    await waitFor(() => expect(onResumed).toHaveBeenCalledWith(true))
  })

  it('does not contact the server when the local password is wrong', async () => {
    unlockSessionWithPassword.mockResolvedValue({ ok: false, reason: 'bad-password' })
    reprovePersonSession.mockClear()
    render(
      <LockOverlay
        rt={rt}
        session={session}
        onUnlock={vi.fn()}
        onSwitchUser={vi.fn()}
        onForceLogout={vi.fn()}
      />,
    )
    fireEvent.change(screen.getByLabelText(/^Mot de passe$/i), { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: /Déverrouiller/i }))
    // recordFailure reports a first failure: four tries left before the forced sign-out.
    expect(await screen.findByRole('alert')).toHaveTextContent(fmt(S.lock.wrongPassword, { left: 4 }))
    expect(reprovePersonSession).not.toHaveBeenCalled()
  })

  it('closes the session when the account last day has passed, without a lockout try', async () => {
    unlockSessionWithPassword.mockResolvedValue({ ok: false, reason: 'access-ended' })
    const onForceLogout = vi.fn()
    const onUnlock = vi.fn()
    render(
      <LockOverlay
        rt={rt}
        session={session}
        onUnlock={onUnlock}
        onSwitchUser={vi.fn()}
        onForceLogout={onForceLogout}
      />,
    )
    fireEvent.change(screen.getByLabelText(/^Mot de passe$/i), { target: { value: 'correct horse' } })
    fireEvent.click(screen.getByRole('button', { name: /Déverrouiller/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(S.syncStatus.accountAccessEnded)
    expect(onForceLogout).toHaveBeenCalledOnce()
    expect(onUnlock).not.toHaveBeenCalled()
    expect(lockout.recordFailure).not.toHaveBeenCalled()
    expect(reprovePersonSession).not.toHaveBeenCalled()
  })

  it('closes the session when the account is closed for inactivity, without a lockout try', async () => {
    unlockSessionWithPassword.mockResolvedValue({ ok: false, reason: 'idle' })
    const onForceLogout = vi.fn()
    render(
      <LockOverlay
        rt={rt}
        session={session}
        onUnlock={vi.fn()}
        onSwitchUser={vi.fn()}
        onForceLogout={onForceLogout}
      />,
    )
    fireEvent.change(screen.getByLabelText(/^Mot de passe$/i), { target: { value: 'correct horse' } })
    fireEvent.click(screen.getByRole('button', { name: /Déverrouiller/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(S.syncStatus.accountInactive)
    expect(onForceLogout).toHaveBeenCalledOnce()
    expect(lockout.recordFailure).not.toHaveBeenCalled()
  })

  it('closes the session when this workstation already heard the account was deactivated', async () => {
    unlockSessionWithPassword.mockResolvedValue({ ok: false, reason: 'deactivated' })
    const onForceLogout = vi.fn()
    render(
      <LockOverlay
        rt={rt}
        session={session}
        onUnlock={vi.fn()}
        onSwitchUser={vi.fn()}
        onForceLogout={onForceLogout}
      />,
    )
    fireEvent.change(screen.getByLabelText(/^Mot de passe$/i), { target: { value: 'correct horse' } })
    fireEvent.click(screen.getByRole('button', { name: /Déverrouiller/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(S.syncStatus.accountDeactivated)
    expect(onForceLogout).toHaveBeenCalledOnce()
    expect(lockout.recordFailure).not.toHaveBeenCalled()
  })
})
