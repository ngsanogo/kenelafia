import { useState, type FormEvent, type ReactNode } from 'react'
import { AlertTriangle, ShieldAlert } from 'lucide-react'
import { StaffPrivacyNotice } from '@/ui/common/StaffPrivacyNotice'
import { Alert, Button, Field } from '@/ui/common/primitives'
import { RecoveryKeyStep } from './EnrollmentScreen'
import { BackLink, CenteredLayout, DoorCard, ScreenTitle } from './doorChrome'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import {
  authenticate,
  findUserByUsername,
  sessionActor,
  type AuthenticatedSession,
} from '@/auth/session'
import { verifyPasswordConstantTime } from '@kenelafia/api-contract'
import { recoverWithKeyAuth } from '@/auth/vault'
import { getLockout, lockoutStatus, recordFailure, recordSuccess } from '@/auth/lockout'
import { passwordProblem } from '@/auth/passwordPolicy'
import { logAccessBestEffort } from '@/repo/accessLog'
import { nowMillis } from '@/core/clock'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { User } from '@kenelafia/domain/entities'
import {
  FacilityLoginError,
  FacilityMfaChallenge,
  MFA_RESTART_CODES,
  finishFacilityMfa,
  finishFacilityMfaWithPasskey,
  loginWithFacility,
} from '@/auth/facilitySession'
import { MfaChallengeFields } from '../account/MfaChallengePanel'
import { FacilityHttpError } from '@/api/facility'
import { SyncTimeoutError } from '@/sync/config'
import { isRecoveryEnabled } from '@/auth/enrollment'
import { requiresPlatformProvisioning } from '@/app/platformRouting'
import { demoFacilityId } from '@/demo/config'
import { publicBookingPath } from '@/booking/publicRoute'
import { openAccount } from '@/ecosystem/accountRoute'

/** Local login — username + password. A new browser enrols on that proof. */
export function LoginScreen({
  rt,
  site,
  onLogin,
  onBootstrap,
  onBack,
  onOtherFacility,
  demoMode = false,
}: {
  rt: AppRuntime
  site: SiteSingleton | null
  onLogin: (auth: AuthenticatedSession) => void
  /** Called when login created the local site (first post on this workstation). */
  onBootstrap?: (site: SiteSingleton, auth: AuthenticatedSession) => void
  onBack?: () => void
  /**
   * Sign in to an establishment other than this one, through the ordinary sign-in where the
   * identifier and password find it: the demo, which opens on its own practice.
   */
  onOtherFacility?: () => void
  demoMode?: boolean
}) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [lockedSec, setLockedSec] = useState(0)
  const [mode, setMode] = useState<'login' | 'recovery'>('login')
  const [recoveryKey, setRecoveryKey] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [newPasswordConfirm, setNewPasswordConfirm] = useState('')
  const [recovErr, setRecovErr] = useState<string | null>(null)
  const [recovBusy, setRecovBusy] = useState(false)
  const [recoveryUser, setRecoveryUser] = useState<User | null>(null)
  const [pendingBootstrap, setPendingBootstrap] = useState<{
    site: SiteSingleton
    auth: AuthenticatedSession
    recoveryKey: string
  } | null>(null)
  const [mfa, setMfa] = useState<{
    ticket: string
    enroll: boolean
    otpauthUrl?: string
    totpSecret?: string
    webauthnAvailable?: boolean
  } | null>(null)
  const [totpCode, setTotpCode] = useState('')

  const recoveryAllowed = isRecoveryEnabled(site)
  const firstVisit = !site?.siteId

  function resetRecoveryFields() {
    setRecoveryKey('')
    setNewPassword('')
    setNewPasswordConfirm('')
    setRecovErr(null)
    setRecoveryUser(null)
  }

  function loginErrorMessage(code: string): string {
    const map = S.login.facilityErrors as Record<string, string>
    return map[code] ?? S.login.facilityErrors.request_failed
  }

  /**
   * Back to the first step: the ticket in hand is dead (expired, spent, or the person is locked) or
   * the person chose to go back. The password goes too — the next attempt proves it again — and the
   * username stays, since it was not the problem.
   */
  function restartSignIn() {
    setMfa(null)
    setTotpCode('')
    setPassword('')
  }

  function resolveLoginError(err: unknown): string {
    if (err instanceof FacilityLoginError) return loginErrorMessage(err.code)
    if (err instanceof FacilityHttpError) return loginErrorMessage(err.code)
    if (err instanceof SyncTimeoutError) return loginErrorMessage('server_offline')
    if (err instanceof TypeError) return S.login.facilityErrors.network_blocked
    return loginErrorMessage('request_failed')
  }

  async function submitRecovery(e: FormEvent) {
    e.preventDefault()
    if (!site) return
    const issue = passwordProblem(newPassword)
    if (issue === 'too-long') return setRecovErr(S.enrollment.errPasswordLong)
    if (issue === 'trivial') return setRecovErr(S.enrollment.errPasswordWeak)
    if (issue === 'breached') return setRecovErr(S.enrollment.errPasswordBreached)
    if (issue === 'no-letter') return setRecovErr(S.enrollment.errPasswordNoLetter)
    if (issue === 'no-digit') return setRecovErr(S.enrollment.errPasswordNoDigit)
    if (issue) return setRecovErr(S.enrollment.errPassword)
    if (newPassword !== newPasswordConfirm) return setRecovErr(S.enrollment.errPasswordMismatch)

    setRecovBusy(true)
    setRecovErr(null)
    try {
      const user = recoveryUser ?? (await findUserByUsername(rt, username))
      if (!user) {
        // Same rule as the sign-in screen: a recovery attempt for a username that does not exist
        // must be indistinguishable from one with a wrong key, or this second entry point reopens
        // the enumeration the first one closes.
        setRecovErr(S.login.recoveryInvalid)
        return
      }
      const actor = {
        siteId: site.siteId,
        deviceId: rt.device.deviceId,
        userId: user.id,
        userName: user.name,
        role: user.role,
      }
      const auth = await recoverWithKeyAuth(rt, site, user.id, recoveryKey.trim(), newPassword)
      if (!auth) {
        void logAccessBestEffort(rt.db, { actor, action: 'login-failed' }, rt.keyProvider)
        setRecovErr(S.login.recoveryInvalid)
        return
      }
      rt.keyProvider.setDek(auth.session.dek)
      void logAccessBestEffort(
        rt.db,
        { actor: sessionActor(auth.session), action: 'login' },
        rt.keyProvider,
      )
      onLogin(auth)
    } finally {
      setRecovBusy(false)
    }
  }

  async function applyFacilityResult(result: {
    site: SiteSingleton
    auth: AuthenticatedSession
    recoveryKey?: string
  }) {
    setMfa(null)
    setTotpCode('')
    if (result.recoveryKey) {
      setPendingBootstrap({
        site: result.site,
        auth: result.auth,
        recoveryKey: result.recoveryKey,
      })
      return
    }
    if (!site) onBootstrap?.(result.site, result.auth)
    else onLogin(result.auth)
  }

  async function completeMfaWithCode(ticket: string, code: string) {
    try {
      const result = await finishFacilityMfa(rt, password, ticket, code)
      await applyFacilityResult(result)
    } catch (err) {
      if (err instanceof FacilityLoginError && MFA_RESTART_CODES.has(err.code)) restartSignIn()
      else setTotpCode('')
      throw err
    }
  }

  async function completeMfaWithPasskey(ticket: string) {
    setBusy(true)
    setError(null)
    try {
      const result = await finishFacilityMfaWithPasskey(rt, password, ticket)
      await applyFacilityResult(result)
    } catch (err) {
      if (err instanceof FacilityLoginError && MFA_RESTART_CODES.has(err.code)) restartSignIn()
      setError(resolveLoginError(err))
    } finally {
      setBusy(false)
    }
  }

  async function submitLogin(e: FormEvent) {
    e.preventDefault()
    const normalized = username.trim().toLowerCase()
    if (!normalized) return setError(S.login.usernameRequired)
    if (!password) return setError(S.login.passwordRequired)
    if (mfa && !/^\d{6}$/.test(totpCode)) return setError(S.login.facilityErrors['auth.mfa_invalid'])

    setBusy(true)
    setError(null)

    try {
      // The demo signs in locally, except the one with a server facility: there, as in
      // production, a member this browser has never seen signs in through the server.
      if (requiresPlatformProvisioning() && (!demoMode || demoFacilityId() !== null)) {
        if (mfa) {
          await completeMfaWithCode(mfa.ticket, totpCode)
          return
        }
        const result = await loginWithFacility(rt, site, {
          username: normalized,
          password,
        })
        if (result.recoveryKey) {
          setPendingBootstrap({
            site: result.site,
            auth: result.auth,
            recoveryKey: result.recoveryKey,
          })
          return
        }
        if (!site) onBootstrap?.(result.site, result.auth)
        else onLogin(result.auth)
        return
      }

      if (!site) return setError(S.login.facilityErrors['site.not_found'])
      const user = await findUserByUsername(rt, normalized)
      if (!user?.passwordHash) {
        /*
         * No account, or an account with no local password: one answer, costing what a real attempt
         * costs. The message is identical to the wrong-password one, and `verifyPasswordConstantTime`
         * with a null hash burns the equivalent decoy KDF, so an unknown username is not measurably
         * faster to reject than a wrong one — closing the timing side channel.
         *
         * Deliberately not recorded as a lockout failure: an unknown username must not create
         * lockout rows, or the lockout table becomes the enumeration oracle instead.
         */
        await verifyPasswordConstantTime(password, null)
        setPassword('')
        return setError(S.login.invalidCredentials)
      }

      const now = nowMillis()
      const pre = lockoutStatus(await getLockout(rt.db, user.id), now)
      if (pre.locked) {
        setLockedSec(Math.ceil(pre.remainingMs / 1000))
        setError(fmt(S.login.locked, { sec: Math.ceil(pre.remainingMs / 1000) }))
        return
      }

      const actor = {
        siteId: site.siteId,
        deviceId: rt.device.deviceId,
        userId: user.id,
        userName: user.name,
        role: user.role,
      }
      const auth = await authenticate(rt, site, normalized, password)
      if (!auth) {
        const after = await recordFailure(rt.db, user.id, now)
        void logAccessBestEffort(rt.db, { actor, action: 'login-failed' }, rt.keyProvider)
        setPassword('')
        if (after.locked) {
          setLockedSec(Math.ceil(after.remainingMs / 1000))
          setError(fmt(S.login.locked, { sec: Math.ceil(after.remainingMs / 1000) }))
        } else {
          setError(S.login.invalidCredentials)
        }
      } else {
        await recordSuccess(rt.db, user.id)
        rt.keyProvider.setDek(auth.session.dek)
        void logAccessBestEffort(
          rt.db,
          { actor: sessionActor(auth.session), action: 'login' },
          rt.keyProvider,
        )
        onLogin(auth)
      }
    } catch (err) {
      if (err instanceof FacilityMfaChallenge) {
        setMfa({
          ticket: err.ticket,
          enroll: err.code === 'auth.mfa_enrollment_required',
          otpauthUrl: err.otpauthUrl,
          totpSecret: err.totpSecret,
          webauthnAvailable: err.webauthnAvailable,
        })
        setError(null)
        return
      }
      setError(resolveLoginError(err))
    } finally {
      setBusy(false)
    }
  }

  if (pendingBootstrap) {
    return (
      <RecoveryKeyStep
        recoveryKey={pendingBootstrap.recoveryKey}
        onContinue={() => {
          const { site: s, auth } = pendingBootstrap
          setPendingBootstrap(null)
          if (!site) onBootstrap?.(s, auth)
          else onLogin(auth)
        }}
      />
    )
  }

  const title = site?.name ?? S.login.bootstrapTitle

  return (
    <CenteredLayout brand>
      {onBack ? <BackLink onPress={onBack}>{S.workspaces.switch}</BackLink> : null}
      <ScreenTitle title={title} subtitle={firstVisit ? S.login.bootstrapSubtitle : S.login.subtitle} />

      <DoorCard>
        {mode === 'recovery' && recoveryAllowed ? (
          <form onSubmit={(e) => void submitRecovery(e)} className="flex flex-col gap-6">
            <BackLink
              onPress={() => {
                setMode('login')
                resetRecoveryFields()
              }}
            >
              {S.login.backToLogin}
            </BackLink>
            <div className="flex flex-col gap-1">
              <h2 className="text-lg font-semibold text-ink">{S.login.recoveryTitle}</h2>
              <p className="text-sm text-muted">{S.login.recoveryHint}</p>
            </div>
            <Field
              label={S.login.username}
              value={username}
              onChange={setUsername}
              autoComplete="username"
              autoFocus
            />
            <Field
              label={S.login.recoveryKeyLabel}
              value={recoveryKey}
              onChange={setRecoveryKey}
              placeholder={S.login.recoveryKeyPlaceholder}
              autoComplete="off"
            />
            <Field
              label={S.login.newPassword}
              type="password"
              value={newPassword}
              onChange={setNewPassword}
              autoComplete="new-password"
            />
            <Field
              label={S.login.newPasswordConfirm}
              type="password"
              value={newPasswordConfirm}
              onChange={setNewPasswordConfirm}
              autoComplete="new-password"
            />
            {recovErr ? <FormError>{recovErr}</FormError> : null}
            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full"
              isDisabled={recovBusy || !username.trim() || !recoveryKey.trim() || !newPassword}
            >
              {recovBusy ? S.login.recoveryBusy : S.login.recoverySubmit}
            </Button>
          </form>
        ) : (
          <form onSubmit={(e) => void submitLogin(e)} className="flex flex-col gap-6">
            {/*
            Locked while a code is owed: the password typed at the first step is the one that
            seals this workstation's database once the code is accepted. An edit here used to
            reach that seal unproven.
          */}
            <Field
              label={S.login.username}
              value={username}
              onChange={setUsername}
              placeholder={S.login.usernamePlaceholder}
              autoComplete="username"
              autoFocus={!mfa}
              isDisabled={mfa !== null}
            />
            <Field
              label={S.login.password}
              type="password"
              value={password}
              onChange={setPassword}
              autoComplete="current-password"
              isDisabled={mfa !== null}
            />
            {mfa ? (
              <MfaChallengeFields
                enroll={mfa.enroll}
                otpauthUrl={mfa.otpauthUrl}
                totpSecret={mfa.totpSecret}
                code={totpCode}
                onCodeChange={setTotpCode}
                webauthnAvailable={mfa.webauthnAvailable}
                onPasskey={() => void completeMfaWithPasskey(mfa.ticket)}
                passkeyBusy={busy}
              />
            ) : null}
            {lockedSec > 0 ? (
              <FormError icon={<ShieldAlert size={16} aria-hidden />}>
                {fmt(S.login.locked, { sec: lockedSec })}
              </FormError>
            ) : error ? (
              // A sign-in failure a screen reader never announces is a failure the person cannot
              // hear. `role="alert"` makes it a live region, and gives the credential-parity test a
              // selector that does not depend on the message text it is comparing.
              <FormError>{error}</FormError>
            ) : null}
            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full"
              isDisabled={
                busy ||
                !username.trim() ||
                !password ||
                lockedSec > 0 ||
                (mfa !== null && totpCode.length !== 6)
              }
            >
              {busy ? S.login.submitBusy : mfa ? S.login.mfaSubmit : S.login.submit}
            </Button>
            {mfa ? (
              <BackLink
                onPress={() => {
                  restartSignIn()
                  setError(null)
                }}
              >
                {S.login.mfaBack}
              </BackLink>
            ) : (
              <ul className="flex flex-col gap-2">
                <li>
                  <DoorLink onPress={openAccount}>{S.ecosystem.openAccount}</DoorLink>
                </li>
                {site ? (
                  <li>
                    <DoorLink onPress={() => window.location.assign(publicBookingPath(site.siteId))}>
                      {S.booking.patientPage}
                    </DoorLink>
                  </li>
                ) : null}
                {recoveryAllowed ? (
                  <li>
                    <DoorLink
                      onPress={() => {
                        setMode('recovery')
                        setError(null)
                      }}
                    >
                      {S.login.forgotPassword}
                    </DoorLink>
                  </li>
                ) : null}
                {onOtherFacility ? (
                  <li>
                    <DoorLink onPress={onOtherFacility}>{S.login.otherFacility}</DoorLink>
                  </li>
                ) : null}
              </ul>
            )}
          </form>
        )}
      </DoorCard>
      <StaffPrivacyNotice compact />
    </CenteredLayout>
  )
}

/** A refused sign-in, said where the person is looking: under the fields, above the button. */
function FormError({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return (
    <Alert tone="error" role="alert" icon={icon ?? <AlertTriangle size={16} aria-hidden />}>
      {children}
    </Alert>
  )
}

/** Another way in or out of the door, written as an ink link. */
function DoorLink({ onPress, children }: { onPress: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onPress}
      className="inline-flex min-h-6 items-center text-left text-sm text-ink underline underline-offset-2 transition-colors hover:text-muted"
    >
      {children}
    </button>
  )
}
