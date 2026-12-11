import { useState, type FormEvent } from 'react'
import { AlertTriangle, ArrowLeft } from 'lucide-react'
import { LegalLinks } from '@/ui/common/LegalLinks'
import { Alert, Button, Field } from '@/ui/common/primitives'
import { MfaChallengeFields } from '@/ui/account/MfaChallengePanel'
import { CenteredLayout } from './doorChrome'
import { S } from '@/i18n'
import {
  completePlatformMfa,
  PlatformHttpError,
  PlatformMfaChallenge,
  platformLogin,
} from '@/api/platform'
import { leavePlatformConsole } from '@/app/platformRouting'

interface ChallengeState {
  ticket: string
  enroll: boolean
  otpauthUrl?: string
  totpSecret?: string
}

export function PlatformLoginScreen({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [challenge, setChallenge] = useState<ChallengeState | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submitPassword(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!username.trim()) return setError(S.platform.login.errUsername)
    if (!password) return setError(S.platform.login.errPassword)
    setBusy(true)
    try {
      await platformLogin(username.trim(), password)
      onLoggedIn()
    } catch (err) {
      if (err instanceof PlatformMfaChallenge) {
        setChallenge({
          ticket: err.mfaTicket,
          enroll: err.code === 'auth.mfa_enrollment_required',
          otpauthUrl: err.otpauthUrl,
          totpSecret: err.totpSecret,
        })
        setCode('')
        setBusy(false)
        return
      }
      setError(loginError(err instanceof PlatformHttpError ? err.code : 'request_failed'))
      setBusy(false)
    }
  }

  async function submitMfa(e: FormEvent) {
    e.preventDefault()
    if (!challenge) return
    setError(null)
    if (!code.trim()) return setError(S.platform.login.errMfaCode)
    setBusy(true)
    try {
      await completePlatformMfa(challenge.ticket, code.trim())
      onLoggedIn()
    } catch (err) {
      setError(loginError(err instanceof PlatformHttpError ? err.code : 'request_failed'))
      setBusy(false)
    }
  }

  return (
    <CenteredLayout brand>
      <div className="flex w-full max-w-sm flex-col gap-6">
        <Button variant="quiet" className="-ml-4 self-start" onPress={leavePlatformConsole}>
          <ArrowLeft size={16} aria-hidden />
          {S.platform.backToApp}
        </Button>
        <header>
          <h1 className="text-xl font-semibold text-ink">{S.platform.login.title}</h1>
          <p className="mt-1 text-sm text-muted">{S.platform.login.subtitle}</p>
        </header>
        {challenge ? (
          <form onSubmit={(e) => void submitMfa(e)} className="flex flex-col gap-4">
            <MfaChallengeFields
              enroll={challenge.enroll}
              otpauthUrl={challenge.otpauthUrl}
              totpSecret={challenge.totpSecret}
              code={code}
              onCodeChange={setCode}
              enrollTitle={S.platform.login.mfaEnrollTitle}
              enrollHint={S.platform.login.mfaEnrollHint}
              verifyTitle={S.platform.login.mfaTitle}
              verifyHint={S.platform.login.mfaHint}
              codeLabel={S.platform.login.mfaCode}
            />
            {error ? (
              <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
                {error}
              </Alert>
            ) : null}
            <Button type="submit" variant="primary" className="mt-2" isDisabled={busy}>
              {busy ? S.platform.login.submitBusy : S.platform.login.mfaSubmit}
            </Button>
            <Button
              variant="quiet"
              isDisabled={busy}
              onPress={() => {
                setChallenge(null)
                setCode('')
                setError(null)
              }}
            >
              {S.platform.login.mfaBack}
            </Button>
          </form>
        ) : (
          <form onSubmit={(e) => void submitPassword(e)} className="flex flex-col gap-4">
            <Field
              label={S.platform.login.username}
              value={username}
              onChange={setUsername}
              autoComplete="username"
              isRequired
              validationBehavior="aria"
              autoFocus
            />
            <Field
              label={S.platform.login.password}
              type="password"
              value={password}
              onChange={setPassword}
              autoComplete="current-password"
              isRequired
            />
            {error ? (
              <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
                {error}
              </Alert>
            ) : null}
            <Button type="submit" variant="primary" className="mt-2" isDisabled={busy}>
              {busy ? S.platform.login.submitBusy : S.platform.login.submit}
            </Button>
          </form>
        )}
        <LegalLinks />
      </div>
    </CenteredLayout>
  )
}

/** Map full API error codes (e.g. `auth.invalid_credentials`) to login copy — not bare keys. */
function loginError(code: string): string {
  if (code === 'auth.invalid_credentials') return S.platform.login.errors.invalid_credentials
  if (code === 'request_failed') return S.platform.login.errors.request_failed
  if (code === 'auth.mfa_invalid') return S.platform.login.errors.mfa_invalid
  if (code === 'auth.mfa_ticket_invalid') return S.platform.login.errors.mfa_ticket_invalid
  if (code === 'auth.mfa_attempts_exhausted') return S.platform.login.errors.mfa_attempts_exhausted
  if (code === 'auth.mfa_locked') return S.platform.login.errors.mfa_locked
  return S.platform.login.errGeneric
}
