import { useEffect, useState, type FormEvent } from 'react'
import { AlertTriangle, Building2, KeyRound } from 'lucide-react'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { Alert, Button, IconCircle, Spinner } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { MFA_RESTART_CODES } from '@/auth/facilitySession'
import { CenteredLayout } from '@/ui/screens/doorChrome'
import { RecoveryKeyReveal } from '@/ui/account/RecoveryKeyReveal'
import { MfaChallengeFields } from '@/ui/account/MfaChallengePanel'
import type { EntryIntent } from './entryIntent'
import type { EcosystemClient } from './ecosystemClient'
import {
  EntryError,
  EntryMfaChallenge,
  enterEstablishmentFromAccount,
  finishEntryMfa,
  finishEntryMfaWithPasskey,
  type EntryResult,
} from './enterEstablishment'

function failureMessage(code: string): string {
  const map = S.ecosystem.entryErrors as Record<string, string>
  return map[code] ?? S.ecosystem.entryErrors.request_failed
}

/**
 * One attempt per intent, whatever React does with the effect. In development StrictMode runs
 * the mount effect twice, and two concurrent `ensureLocalWorkstation` on the same new database would
 * race to insert the site singleton, the second dying with `ConstraintError: Key already exists`.
 * The intent object is created once per press on `/pro/compte`, so it is the right key; a WeakMap lets
 * it go when the screen does.
 */
const attempts = new WeakMap<EntryIntent, Promise<EntryResult>>()

function attemptOnce(
  rt: AppRuntime,
  client: Pick<EcosystemClient, 'enter'>,
  site: SiteSingleton | null,
  intent: EntryIntent,
): Promise<EntryResult> {
  let attempt = attempts.get(intent)
  if (!attempt) {
    attempt = enterEstablishmentFromAccount(rt, client, site, intent)
    attempts.set(intent, attempt)
  }
  return attempt
}

/**
 * Between the account door and the workstation: opens the establishment the person
 * chose on `/pro/compte`, asks for the verification code when the establishment requires one,
 * shows the recovery key when this entry created the vault, and on any refusal hands
 * over to the ordinary sign-in rather than leaving a dead end.
 */
export function EnterEstablishmentScreen({
  rt,
  site,
  intent,
  client,
  onEntered,
  onFallback,
}: {
  rt: AppRuntime
  site: SiteSingleton | null
  intent: EntryIntent
  client: Pick<EcosystemClient, 'enter'>
  onEntered: (result: EntryResult) => void
  onFallback: () => void
}) {
  const [failure, setFailure] = useState<string | null>(null)
  const [reveal, setReveal] = useState<EntryResult | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [challenge, setChallenge] = useState<EntryMfaChallenge | null>(null)
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  function land(result: EntryResult) {
    if (result.recoveryKey) setReveal(result)
    else onEntered(result)
  }

  function settle(err: unknown) {
    if (err instanceof EntryMfaChallenge) {
      setChallenge(err)
      setCode('')
      setCodeError(null)
      return
    }
    setChallenge(null)
    setFailure(err instanceof EntryError ? err.code : 'request_failed')
  }

  useEffect(() => {
    let cancelled = false
    void attemptOnce(rt, client, site, intent)
      .then((result) => {
        if (!cancelled) land(result)
      })
      .catch((err: unknown) => {
        if (!cancelled) settle(err)
      })
    return () => {
      cancelled = true
    }
    // The intent is taken from memory once and never changes identity while this screen is
    // mounted; `attemptOnce` keeps a remount from starting a second bootstrap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent])

  /** A person's explicit "start again": a new entry, hence a new ticket. Not memoised on purpose. */
  function startAgain() {
    setFailure(null)
    setChallenge(null)
    setBusy(true)
    void enterEstablishmentFromAccount(rt, client, site, intent)
      .then(land)
      .catch(settle)
      .finally(() => setBusy(false))
  }

  async function submitCode(event: FormEvent) {
    event.preventDefault()
    if (!challenge) return
    if (!/^\d{6}$/.test(code)) {
      setCodeError(failureMessage('auth.mfa_invalid'))
      return
    }
    setBusy(true)
    setCodeError(null)
    try {
      land(await finishEntryMfa(rt, site, intent, challenge.ticket, code))
    } catch (err) {
      // A wrong code keeps the ticket: type again. A dead ticket (expired, spent, locked, site
      // suspended) cannot take another code — say why and offer a fresh start.
      if (err instanceof EntryError && err.code === 'auth.mfa_invalid') {
        setCode('')
        setCodeError(failureMessage(err.code))
      } else {
        settle(err)
      }
    } finally {
      setBusy(false)
    }
  }

  async function submitPasskey() {
    if (!challenge) return
    setBusy(true)
    setCodeError(null)
    try {
      land(await finishEntryMfaWithPasskey(rt, site, intent, challenge.ticket))
    } catch (err) {
      if (err instanceof EntryError && MFA_RESTART_CODES.has(err.code)) settle(err)
      else setCodeError(failureMessage(err instanceof EntryError ? err.code : 'request_failed'))
    } finally {
      setBusy(false)
    }
  }

  if (reveal?.recoveryKey) {
    return (
      <CenteredLayout>
        <main className="flex w-full max-w-lg flex-col gap-6 text-base text-ink">
          <header className="flex items-center gap-3">
            <IconCircle tone="warn" shape="square">
              <KeyRound size={22} />
            </IconCircle>
            <h1 className="text-xl font-semibold">{S.enrollment.recoveryTitle}</h1>
          </header>
          <p className="text-muted">{S.enrollment.recoveryIntro}</p>
          <RecoveryKeyReveal recoveryKey={reveal.recoveryKey} />
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
              className="mt-1 size-5 shrink-0 accent-ink"
            />
            <span>{S.enrollment.recoveryAck}</span>
          </label>
          <Button
            variant="primary"
            size="lg"
            isDisabled={!acknowledged}
            onPress={() => onEntered(reveal)}
          >
            {S.enrollment.recoveryContinue}
          </Button>
        </main>
      </CenteredLayout>
    )
  }

  if (challenge) {
    return (
      <CenteredLayout>
        <main className="flex w-full max-w-lg flex-col gap-6 text-base text-ink">
          <header className="flex items-center gap-3">
            <IconCircle tone="primary" shape="square">
              <Building2 size={22} />
            </IconCircle>
            <h1 className="min-w-0 text-xl font-semibold break-words">{intent.siteName}</h1>
          </header>
          <form onSubmit={(event) => void submitCode(event)} className="flex flex-col gap-4">
            <MfaChallengeFields
              enroll={challenge.code === 'auth.mfa_enrollment_required'}
              otpauthUrl={challenge.otpauthUrl}
              totpSecret={challenge.totpSecret}
              code={code}
              onCodeChange={setCode}
              webauthnAvailable={challenge.webauthnAvailable}
              onPasskey={() => void submitPasskey()}
              passkeyBusy={busy}
            />
            {codeError ? (
              <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
                {codeError}
              </Alert>
            ) : null}
            <div className="flex flex-col gap-2">
              <Button type="submit" variant="primary" size="lg" isDisabled={busy || code.length !== 6}>
                {busy ? S.ecosystem.busy : S.login.mfaSubmit}
              </Button>
              <Button type="button" variant="quiet" size="lg" isDisabled={busy} onPress={onFallback}>
                {S.ecosystem.entryFallback}
              </Button>
            </div>
          </form>
        </main>
      </CenteredLayout>
    )
  }

  return (
    <CenteredLayout>
      <main className="flex w-full max-w-lg flex-col gap-6 text-base text-ink">
        <header className="flex items-center gap-3">
          <IconCircle tone={failure ? 'warn' : 'primary'} shape="square">
            <Building2 size={22} />
          </IconCircle>
          <div className="min-w-0">
            <h1 className="text-xl font-semibold break-words">{intent.siteName}</h1>
            <p className="text-muted">
              {failure
                ? S.ecosystem.entryFailedTitle
                : fmt(S.ecosystem.entering, { site: intent.siteName })}
            </p>
          </div>
        </header>
        {failure ? (
          <>
            <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
              {failureMessage(failure)}
            </Alert>
            <p className="text-muted">
              {fmt(S.ecosystem.entryFallbackHint, { login: intent.accountLogin })}
            </p>
            <div className="flex flex-col gap-2">
              <Button variant="primary" size="lg" onPress={onFallback}>
                {S.ecosystem.entryFallback}
              </Button>
              {MFA_RESTART_CODES.has(failure) ? (
                <Button size="lg" isDisabled={busy} onPress={startAgain}>
                  {S.ecosystem.entryRetry}
                </Button>
              ) : null}
            </div>
          </>
        ) : (
          <p className="flex items-center gap-2 text-muted" role="status">
            <Spinner />
            {S.ecosystem.busy}
          </p>
        )}
      </main>
    </CenteredLayout>
  )
}
