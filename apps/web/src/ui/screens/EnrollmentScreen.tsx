import { useEffect, useState, type FormEvent } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Alert, Button, Field, SelectField } from '@/ui/common/primitives'
import { RecoveryKeyReveal } from '../account/RecoveryKeyReveal'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { AuthenticatedSession } from '@/auth/session'
import { authenticate } from '@/auth/session'
import { enroll, resolveUsername } from '@/auth/enrollment'
import { ensureServerEnrollment } from '@/sync/engine'
import { isValidCodePrefix, sanitizeCodePrefix, type SiteSingleton } from '@kenelafia/domain/identity'
import { userFacingError } from '@/ui/common/errorMessage'
import { passwordProblem } from '@/auth/passwordPolicy'
import { sanitizeUsername, usernameProblem } from '@kenelafia/api-contract'
import type { User } from '@kenelafia/domain/entities'
import { BackLink, CenteredLayout, DoorCard, ScreenTitle } from './doorChrome'

export function EnrollmentScreen({
  rt,
  onEnrolled,
  onBack,
}: {
  rt: AppRuntime
  onEnrolled: (site: SiteSingleton, auth: AuthenticatedSession) => void
  onBack?: () => void
}) {
  const [siteName, setSiteName] = useState('')
  const [codePrefix, setCodePrefix] = useState('')
  const [userName, setUserName] = useState('')
  const [username, setUsername] = useState('')
  const [usernameTouched, setUsernameTouched] = useState(false)
  // First account is ItAdmin with clinical breadth so a solo owner can work from one login.
  const role: User['role'] = 'ItAdmin'
  const [cpnSchedule, setCpnSchedule] = useState<'FANC4' | 'WHO8'>('FANC4')
  const [termDays, setTermDays] = useState<280 | 287>(280)
  const [password, setPassword] = useState('')
  const [passwordConfirm, setPasswordConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [invalid, setInvalid] = useState<
    'site' | 'prefix' | 'user' | 'username' | 'password' | 'confirm' | null
  >(null)
  const [enrolled, setEnrolled] = useState<{
    site: SiteSingleton
    auth: AuthenticatedSession
    recoveryKey?: string
    serverOutcome: 'enrolled' | 'already' | 'offline' | 'failed'
  } | null>(null)

  useEffect(() => {
    if (usernameTouched || !userName.trim()) return
    void resolveUsername(rt, userName).then((suggested) => setUsername(suggested))
  }, [userName, usernameTouched, rt])

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    const reject = (
      which: 'site' | 'prefix' | 'user' | 'username' | 'password' | 'confirm',
      message: string,
    ) => {
      setInvalid(which)
      setError(message)
    }
    if (!siteName.trim()) return reject('site', S.enrollment.errSite)
    if (!isValidCodePrefix(codePrefix)) return reject('prefix', S.enrollment.errPrefix)
    if (!userName.trim()) return reject('user', S.enrollment.errUser)
    const userIssue = usernameProblem(username)
    if (userIssue === 'invalid-format') return reject('username', S.enrollment.errUsernameFormat)
    if (userIssue) return reject('username', S.enrollment.errUsername)
    const pwIssue = passwordProblem(password)
    if (pwIssue === 'too-long') return reject('password', S.enrollment.errPasswordLong)
    if (pwIssue === 'trivial') return reject('password', S.enrollment.errPasswordWeak)
    if (pwIssue === 'breached') return reject('password', S.enrollment.errPasswordBreached)
    if (pwIssue === 'no-letter') return reject('password', S.enrollment.errPasswordNoLetter)
    if (pwIssue === 'no-digit') return reject('password', S.enrollment.errPasswordNoDigit)
    if (pwIssue) return reject('password', S.enrollment.errPassword)
    if (password !== passwordConfirm) return reject('confirm', S.enrollment.errPasswordMismatch)
    setInvalid(null)

    setBusy(true)
    try {
      const resolvedUsername = await resolveUsername(rt, userName, username)
      const { site, recoveryKey } = await enroll(rt, {
        siteName,
        codePrefix,
        userName,
        username: resolvedUsername,
        role,
        password,
        cpnSchedule,
        termDays,
      })
      const auth = await authenticate(rt, site, resolvedUsername, password)
      if (!auth) throw new Error(S.enrollment.errLoginAfter)
      const serverOutcome = await ensureServerEnrollment(
        { siteId: site.siteId, siteName: site.name, codePrefix: site.codePrefix },
        { deviceId: rt.device.deviceId, label: rt.device.label },
      )
      setEnrolled({ site, auth, recoveryKey, serverOutcome })
    } catch (err) {
      setError(userFacingError(err))
      setBusy(false)
    }
  }

  if (enrolled) {
    return (
      <RecoveryKeyStep
        recoveryKey={enrolled.recoveryKey}
        serverOutcome={enrolled.serverOutcome}
        onContinue={() => onEnrolled(enrolled.site, enrolled.auth)}
      />
    )
  }

  return (
    <CenteredLayout brand>
      {onBack ? <BackLink onPress={onBack}>{S.workspaces.switch}</BackLink> : null}
      <ScreenTitle title={S.enrollment.title} subtitle={S.enrollment.subtitle} />

      <DoorCard>
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-6">
          <Field
            label={S.enrollment.siteName}
            value={siteName}
            onChange={setSiteName}
            placeholder={S.enrollment.siteNamePlaceholder}
            autoComplete="off"
            isRequired
            autoFocus={invalid === null || invalid === 'site'}
            isInvalid={invalid === 'site'}
            errorMessage={invalid === 'site' ? (error ?? undefined) : undefined}
          />
          <Field
            label={S.enrollment.codePrefix}
            value={codePrefix}
            onChange={(v) => setCodePrefix(sanitizeCodePrefix(v))}
            placeholder={S.enrollment.codePrefixPlaceholder}
            description={S.enrollment.codePrefixDesc}
            autoComplete="off"
            autoFocus={invalid === 'prefix'}
            isInvalid={invalid === 'prefix'}
            errorMessage={invalid === 'prefix' ? (error ?? undefined) : undefined}
          />
          <Field
            label={S.enrollment.userName}
            value={userName}
            onChange={setUserName}
            placeholder={S.enrollment.userNamePlaceholder}
            autoComplete="off"
            isRequired
            autoFocus={invalid === 'user'}
            isInvalid={invalid === 'user'}
            errorMessage={invalid === 'user' ? (error ?? undefined) : undefined}
          />
          <Field
            label={S.enrollment.username}
            value={username}
            onChange={(v) => {
              setUsernameTouched(true)
              setUsername(sanitizeUsername(v))
            }}
            placeholder={S.enrollment.usernamePlaceholder}
            description={S.enrollment.usernameDesc}
            autoComplete="username"
            isRequired
            autoFocus={invalid === 'username'}
            isInvalid={invalid === 'username'}
            errorMessage={invalid === 'username' ? (error ?? undefined) : undefined}
          />

          <p className="text-sm text-muted">{S.settings.productBody}</p>

          <SelectField
            label={S.enrollment.cpnSchedule}
            options={[
              { key: 'FANC4', label: S.enrollment.scheduleFanc4 },
              { key: 'WHO8', label: S.enrollment.scheduleWho8 },
            ]}
            selectedKey={cpnSchedule}
            onChange={(k) => setCpnSchedule(k as 'FANC4' | 'WHO8')}
          />
          <SelectField
            label={S.enrollment.termDays}
            options={[
              { key: '280', label: S.enrollment.term280 },
              { key: '287', label: S.enrollment.term287 },
            ]}
            selectedKey={String(termDays)}
            onChange={(k) => setTermDays(Number(k) as 280 | 287)}
          />

          <div className="grid gap-6 sm:grid-cols-2 sm:gap-3">
            <Field
              label={S.enrollment.password}
              type="password"
              value={password}
              onChange={setPassword}
              autoComplete="new-password"
              autoFocus={invalid === 'password'}
              isInvalid={invalid === 'password'}
              errorMessage={invalid === 'password' ? (error ?? undefined) : undefined}
            />
            <Field
              label={S.enrollment.passwordConfirm}
              type="password"
              value={passwordConfirm}
              onChange={setPasswordConfirm}
              autoComplete="new-password"
              autoFocus={invalid === 'confirm'}
              isInvalid={invalid === 'confirm'}
              errorMessage={invalid === 'confirm' ? (error ?? undefined) : undefined}
            />
          </div>

          {error ? (
            <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
              {error}
            </Alert>
          ) : null}

          <Button type="submit" variant="primary" size="lg" isDisabled={busy} className="w-full">
            {busy ? S.enrollment.submitBusy : S.enrollment.submit}
          </Button>
        </form>
      </DoorCard>
    </CenteredLayout>
  )
}

/** Recovery key shown once (ack required); shared by enrolment and first local facility sign-in. */
export function RecoveryKeyStep({
  recoveryKey,
  serverOutcome,
  onContinue,
}: {
  recoveryKey?: string
  /** Server enrolment outcome when this step follows enrol. */
  serverOutcome?: 'enrolled' | 'already' | 'offline' | 'failed'
  onContinue: () => void
}) {
  const [ack, setAck] = useState(false)
  const needsRecoveryAck = Boolean(recoveryKey)
  const serverOk = serverOutcome === 'enrolled' || serverOutcome === 'already'

  return (
    <CenteredLayout brand>
      <ScreenTitle title={S.enrollment.recoveryTitle} />

      <DoorCard>
        {serverOutcome ? (
          <Alert tone={serverOk ? 'success' : 'warn'}>
            {serverOk
              ? S.enrollment.serverEnrolled
              : serverOutcome === 'offline'
                ? S.enrollment.serverRequired
                : S.enrollment.serverFailed}
          </Alert>
        ) : null}
        {recoveryKey ? (
          <>
            <p className="text-base text-muted">{S.enrollment.recoveryIntro}</p>
            <RecoveryKeyReveal recoveryKey={recoveryKey} />
            <label className="flex items-start gap-3 text-base text-ink">
              <input
                type="checkbox"
                checked={ack}
                onChange={(e) => setAck(e.target.checked)}
                className="mt-1 size-4 shrink-0 accent-ink"
              />
              <span>{S.enrollment.recoveryAck}</span>
            </label>
          </>
        ) : null}

        <Button
          type="button"
          variant="primary"
          size="lg"
          onPress={onContinue}
          isDisabled={needsRecoveryAck && !ack}
          className="w-full"
        >
          {S.enrollment.recoveryContinue}
        </Button>
      </DoorCard>
    </CenteredLayout>
  )
}
