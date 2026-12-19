import { useId, useState, type FormEvent } from 'react'
import { ArrowLeft, Lock } from 'lucide-react'
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components'
import type { AppRuntime } from '@/app/runtime'
import { unlockSessionWithPassword, type AuthenticatedSession, type Session } from '@/auth/session'
import { getLockout, lockoutStatus, recordFailure, recordSuccess } from '@/auth/lockout'
import { nowMillis } from '@/core/clock'
import { S, fmt } from '@/i18n'
import { reprovePersonSession } from '@/sync/personSessionRenewal'
import { Button, NativePasswordInput } from '@/ui/common/primitives'

const MAX_LOCK_ATTEMPTS = 5

export function LockOverlay({
  rt,
  session,
  onUnlock,
  onResumed,
  onSwitchUser,
  onForceLogout,
}: {
  rt: AppRuntime
  session: Session
  /** The local unlock succeeded: the screen opens, the work behind it still waits. */
  onUnlock: (auth: AuthenticatedSession) => void
  /**
   * The server has answered the re-proof that follows the unlock: the background work may resume.
   * `restored` is false when it did not mint a fresh person session (offline, refused).
   */
  onResumed?: (restored: boolean) => void
  onSwitchUser: () => void
  onForceLogout: () => void
}) {
  const user = session.user
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [lockedSec, setLockedSec] = useState(0)
  const passwordId = useId()

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      if (!user.passwordHash) {
        onForceLogout()
        return
      }

      const now = nowMillis()
      const pre = lockoutStatus(await getLockout(rt.db, user.id), now)
      if (pre.locked) {
        setLockedSec(Math.ceil(pre.remainingMs / 1000))
        setError(fmt(S.login.locked, { sec: Math.ceil(pre.remainingMs / 1000) }))
        return
      }

      const unlocked = await unlockSessionWithPassword(rt, session, password)
      if (!unlocked.ok) {
        setPassword('')
        if (unlocked.reason === 'access-ended') {
          // The last day has passed: do not count a lockout try, close the session.
          setError(S.syncStatus.accountAccessEnded)
          onForceLogout()
          return
        }
        if (unlocked.reason === 'deactivated') {
          setError(S.syncStatus.accountDeactivated)
          onForceLogout()
          return
        }
        if (unlocked.reason === 'idle') {
          setError(S.syncStatus.accountInactive)
          onForceLogout()
          return
        }
        const after = await recordFailure(rt.db, user.id, now)
        if (after.locked) {
          setLockedSec(Math.ceil(after.remainingMs / 1000))
          setError(fmt(S.login.locked, { sec: Math.ceil(after.remainingMs / 1000) }))
        } else {
          // The overlay signs the person out at MAX_LOCK_ATTEMPTS: say how many tries are left.
          setError(fmt(S.lock.wrongPassword, { left: Math.max(0, MAX_LOCK_ATTEMPTS - after.failed) }))
        }
        if (after.failed >= MAX_LOCK_ATTEMPTS) onForceLogout()
        return
      }

      await recordSuccess(rt.db, user.id)
      const provenPassword = password
      setPassword('')
      onUnlock(unlocked.auth)
      // The password was just verified locally: prove the person to the server too, which restarts
      // the person session and its ceiling. The UI unlock stays instant; sync and the
      // other calls to the server resume only once it has answered, so none goes out with the
      // session the lock held, which may have lapsed. A failed re-proof shows at the next sync: if
      // the session it needed is refused, the note under the bar asks for the password.
      const restored = user.username
        ? await reprovePersonSession(session.ctx.siteId, {
            username: user.username,
            password: provenPassword,
          })
        : true
      onResumed?.(restored)
    } finally {
      setBusy(false)
    }
  }

  // The overlay is opaque: what sits behind a locked session is a patient's record.
  return (
    <ModalOverlay
      isOpen
      isDismissable={false}
      className="fixed inset-0 z-overlay flex items-center justify-center bg-page px-4"
    >
      <Modal className="w-full max-w-sm outline-none">
        <Dialog className="outline-none">
          <form onSubmit={(e) => void submit(e)} className="flex w-full flex-col gap-6">
            <div className="flex flex-col gap-2">
              <Lock size={24} className="text-muted" aria-hidden />
              <Heading slot="title" className="text-xl font-semibold text-ink">
                {S.lock.title}
              </Heading>
              <p className="text-base break-words text-muted">
                {fmt(S.lock.subtitle, { name: user.name })}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <label htmlFor={passwordId} className="text-sm font-medium text-ink">
                {S.lock.passwordLabel}
              </label>
              <NativePasswordInput
                id={passwordId}
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                className="w-full"
              />
              {lockedSec > 0 || error ? (
                <p role="alert" className="text-sm text-alert">
                  {lockedSec > 0 ? fmt(S.login.locked, { sec: lockedSec }) : error}
                </p>
              ) : null}
            </div>
            <Button
              type="submit"
              variant="primary"
              size="lg"
              isDisabled={busy || password.length === 0 || lockedSec > 0}
              className="w-full"
            >
              {busy ? S.common.loading : S.lock.unlock}
            </Button>
            <button
              type="button"
              onClick={onSwitchUser}
              className="inline-flex min-h-10 items-center gap-2 self-start text-sm text-muted transition-colors hover:text-ink"
            >
              <ArrowLeft size={16} aria-hidden /> {S.login.switchUser}
            </button>
          </form>
        </Dialog>
      </Modal>
    </ModalOverlay>
  )
}
