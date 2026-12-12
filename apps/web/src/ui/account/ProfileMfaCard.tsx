import { useCallback, useState, type FormEvent } from 'react'
import { AlertTriangle, CircleCheck, KeyRound, ShieldCheck, ShieldOff, Trash2 } from 'lucide-react'
import type {
  FacilityMfaProof,
  FacilityMfaSetupResponse,
  FacilityMfaStatusResponse,
} from '@kenelafia/api-contract'
import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { Alert, Button, Card, Field, Table, TD_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { MfaSecretReveal } from './MfaChallengePanel'
import { useLoadEffect } from '../common/useLoadEffect'
import { runWithStepUp, useStepUp } from './StepUpDialog'
import { S } from '@/i18n'
import type { Session } from '@/auth/session'
import { saveMfaTrust } from '@/auth/mfaTrust'
import {
  FacilityHttpError,
  beginOwnWebAuthnProof,
  beginOwnWebAuthnRegistration,
  confirmOwnMfa,
  deleteOwnWebAuthnCredential,
  disableOwnMfa,
  finishOwnWebAuthnRegistration,
  getOwnMfaStatus,
  listOwnWebAuthnCredentials,
  setupOwnMfa,
  type FacilityWebAuthnCredential,
} from '@/api/facility'
import { loadPersonSession, loadSyncToken } from '@/sync/config'
import { cleanMfaCode, isCompleteMfaCode, resetMfaStep, type MfaCardStep } from './mfaCardSteps'

/** What the card is doing: nothing, or one of the three self-service acts in progress. */
type Step = MfaCardStep<FacilityMfaSetupResponse>

/** A change to one's second factor. Whoever already holds one shows it first. */
type Change = { kind: 'app' } | { kind: 'addPasskey' } | { kind: 'removePasskey'; credentialId: string }

function errorMessage(err: unknown): string {
  const map = S.mfa.errors as Record<string, string>
  if (err instanceof FacilityHttpError) return map[err.code] ?? S.mfa.errors.request_failed
  return S.mfa.errors.request_failed
}

/**
 * The person's own two-factor authentication, on "My profile".
 *
 * Everything here happens on the server — the secret never touches the local database — so the
 * card needs a live server session; without one it says so instead of offering buttons that would
 * fail. A new authenticator is a CANDIDATE until a code from it is confirmed; turning it off takes a
 * code and is not offered while the facility or an administrator requires it. Passkeys register
 * beside TOTP when the server has WebAuthn RP env configured; sensitive passkey acts need a fresh
 * password (step-up). Whoever holds a second factor shows it before any of theirs changes: a code of
 * the app, or the passkey.
 */
export function ProfileMfaCard({ session }: { session: Session }) {
  const siteId = session.ctx.siteId
  const askStepUp = useStepUp()
  const [status, setStatus] = useState<FacilityMfaStatusResponse | null | 'offline'>(null)
  const [passkeys, setPasskeys] = useState<FacilityWebAuthnCredential[] | null>(null)
  const [step, setStep] = useState<Step>({ kind: 'idle' })
  const [change, setChange] = useState<Change>({ kind: 'app' })
  const [code, setCode] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const ready = status !== null && status !== 'offline' ? status : null
  const passkeyList = passkeys ?? []
  const protectedAccount = ready !== null && (ready.enrolled || passkeyList.length > 0)

  function stepUpReq() {
    const username = session.user.username?.trim()
    if (!username) throw new FacilityHttpError(401, 'auth.step_up_required')
    return { siteId, username }
  }

  const reload = useCallback(async () => {
    if (!loadSyncToken(siteId) || !loadPersonSession(siteId)) {
      setStatus('offline')
      setPasskeys(null)
      return
    }
    try {
      setStatus(await getOwnMfaStatus(siteId))
      try {
        const listed = await listOwnWebAuthnCredentials(siteId)
        setPasskeys(listed.credentials)
      } catch (err) {
        // 503 when RP env is unset — passkeys simply are not offered.
        if (err instanceof FacilityHttpError && err.code === 'auth.webauthn_unavailable') {
          setPasskeys([])
        } else {
          setPasskeys([])
        }
      }
    } catch {
      setStatus('offline')
      setPasskeys(null)
    }
  }, [siteId])
  useLoadEffect(reload)

  function begin(next: Step) {
    resetMfaStep(next, setStep, setCode, setError, setNotice)
  }

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (err) {
      setCode('')
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function apply(next: Change, proof: FacilityMfaProof): Promise<void> {
    if (next.kind === 'app') {
      begin({ kind: 'confirm', setup: await setupOwnMfa(siteId, proof) })
      return
    }
    if (next.kind === 'addPasskey') {
      const began = await beginOwnWebAuthnRegistration(siteId, proof)
      const attestation = await startRegistration({ optionsJSON: began.options })
      await finishOwnWebAuthnRegistration(siteId, {
        challenge: began.options.challenge,
        response: attestation as unknown as Record<string, unknown>,
      })
    } else {
      await deleteOwnWebAuthnCredential(siteId, next.credentialId, proof)
    }
    begin({ kind: 'idle' })
    setNotice(next.kind === 'addPasskey' ? S.mfa.passkeyAdded : S.mfa.passkeyRemoved)
    await reload()
  }

  async function passkeyProof(): Promise<FacilityMfaProof> {
    const { options } = await beginOwnWebAuthnProof(siteId)
    const answer = await startAuthentication({ optionsJSON: options })
    return {
      webauthn: {
        challenge: options.challenge,
        response: answer as unknown as Record<string, unknown>,
      },
    }
  }

  function applyWith(next: Change, prove: () => Promise<FacilityMfaProof>): Promise<void> {
    return run(() =>
      runWithStepUp(askStepUp, stepUpReq, async () => {
        await apply(next, await prove())
      }),
    )
  }

  /** Asks for the app's code when there is an app, for the passkey otherwise, for nothing at first. */
  function start(next: Change): void {
    if (ready?.enrolled) {
      setChange(next)
      begin({ kind: 'proveCurrent' })
    } else {
      void applyWith(next, passkeyList.length > 0 ? passkeyProof : async () => ({}))
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!isCompleteMfaCode(code)) {
      setError(S.mfa.errors['auth.mfa_invalid'])
      return
    }
    if (step.kind === 'proveCurrent') {
      await applyWith(change, async () => ({ currentCode: code }))
    } else if (step.kind === 'confirm') {
      await run(async () => {
        const confirmed = await confirmOwnMfa(siteId, code)
        // The workstation that just proved the new factor is remembered for this person.
        saveMfaTrust(siteId, session.user.id, confirmed.mfaTrustToken)
        begin({ kind: 'idle' })
        setNotice(S.mfa.confirmed)
        await reload()
      })
    } else if (step.kind === 'disable') {
      await run(async () => {
        await runWithStepUp(askStepUp, stepUpReq, () => disableOwnMfa(siteId, code))
        begin({ kind: 'idle' })
        setNotice(S.mfa.disabled)
        await reload()
      })
    }
  }

  return (
    <Card title={S.mfa.profileTitle} description={S.mfa.profileHint}>
      {status === 'offline' ? <p className="text-sm text-muted">{S.mfa.offline}</p> : null}

      {ready ? (
        <div className="flex flex-col gap-4">
          <p className="flex items-center gap-2 text-base text-ink" role="status">
            {protectedAccount ? (
              <ShieldCheck size={18} aria-hidden className="shrink-0" />
            ) : (
              <ShieldOff size={18} aria-hidden className="shrink-0 text-muted" />
            )}
            {protectedAccount ? S.mfa.statusActive : S.mfa.statusInactive}
          </p>
          {ready.requiredBy === 'site' ? (
            <p className="text-sm text-muted">{S.mfa.requiredBySite}</p>
          ) : ready.requiredBy === 'administrator' ? (
            <p className="text-sm text-muted">{S.mfa.requiredByAdmin}</p>
          ) : null}

          {notice ? (
            <Alert tone="success" role="status" icon={<CircleCheck size={16} aria-hidden />}>
              {notice}
            </Alert>
          ) : null}

          {step.kind === 'idle' ? (
            <div className="flex flex-wrap gap-2">
              <Button isDisabled={busy} onPress={() => start({ kind: 'app' })}>
                {ready.enrolled ? S.mfa.replace : S.security.mfaEnrollSelf}
              </Button>
              {ready.enrolled && ready.requiredBy === null ? (
                <Button variant="quiet" isDisabled={busy} onPress={() => begin({ kind: 'disable' })}>
                  {S.security.mfaDisableSelf}
                </Button>
              ) : null}
            </div>
          ) : (
            <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
              {step.kind === 'confirm' ? (
                <>
                  <p className="text-sm text-muted">{S.mfa.confirmHint}</p>
                  <MfaSecretReveal
                    otpauthUrl={step.setup.otpauthUrl}
                    totpSecret={step.setup.totpSecret}
                  />
                  <p className="text-sm text-muted">{S.security.mfaSecretOnce}</p>
                </>
              ) : (
                <p className="text-sm text-muted">
                  {step.kind === 'proveCurrent' ? S.mfa.currentCodeHint : S.mfa.disableHint}
                </p>
              )}
              <div className="sm:max-w-xs">
                <Field
                  label={S.mfa.codeLabel}
                  value={code}
                  onChange={(value) => setCode(cleanMfaCode(value))}
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  autoFocus
                />
              </div>
              {error ? (
                <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
                  {error}
                </Alert>
              ) : null}
              {step.kind === 'proveCurrent' && passkeyList.length > 0 ? (
                <div>
                  <Button isDisabled={busy} onPress={() => void applyWith(change, passkeyProof)}>
                    <KeyRound size={16} aria-hidden />
                    {S.login.mfaPasskey}
                  </Button>
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  variant={step.kind === 'disable' ? 'danger' : 'secondary'}
                  isDisabled={busy || code.length !== 6}
                >
                  {step.kind === 'confirm'
                    ? S.security.mfaConfirm
                    : step.kind === 'disable'
                      ? S.security.mfaDisableSelf
                      : S.mfa.continue}
                </Button>
                <Button variant="quiet" isDisabled={busy} onPress={() => begin({ kind: 'idle' })}>
                  {S.common.cancel}
                </Button>
              </div>
            </form>
          )}
          {step.kind === 'idle' && error ? (
            <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
              {error}
            </Alert>
          ) : null}

          {step.kind === 'idle' ? (
            <section className="mt-4 flex flex-col gap-2">
              <h3 className="text-sm font-semibold text-ink">{S.mfa.passkeyTitle}</h3>
              <p className="text-sm text-muted">{S.mfa.passkeyHint}</p>
              {passkeyList.length > 0 ? (
                <Table caption={S.mfa.passkeyTitle} captionHidden>
                  <tbody>
                    {passkeyList.map((cred) => (
                      <tr key={cred.credentialId} className={TR_CLASS}>
                        <td className={`${TD_CLASS} font-mono text-ink`}>
                          {cred.credentialId.slice(0, 12)}…
                        </td>
                        <td className={`${TD_CLASS} text-muted`}>
                          {cred.backedUp ? S.mfa.passkeyBackedUp : null}
                        </td>
                        <td className={`${TD_CLASS} text-right`}>
                          <Button
                            variant="quiet"
                            isDisabled={busy}
                            onPress={() =>
                              start({ kind: 'removePasskey', credentialId: cred.credentialId })
                            }
                          >
                            <Trash2 size={16} aria-hidden />
                            {S.mfa.passkeyRemove}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              ) : (
                <p className="text-sm text-muted">{S.mfa.passkeyEmpty}</p>
              )}
              <div className="mt-1">
                <Button isDisabled={busy} onPress={() => start({ kind: 'addPasskey' })}>
                  <KeyRound size={16} aria-hidden />
                  {S.mfa.passkeyAdd}
                </Button>
              </div>
            </section>
          ) : null}
        </div>
      ) : null}
    </Card>
  )
}
