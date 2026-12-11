import { useCallback, useState, type FormEvent } from 'react'
import { AlertTriangle, CircleCheck, ShieldCheck, ShieldOff } from 'lucide-react'
import type { PersonMfaSetupResponse, PersonMfaStatusResponse } from '@kenelafia/api-contract'
import { Alert, Button, Field, SectionHeading } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { MfaSecretReveal } from '@/ui/account/MfaChallengePanel'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import {
  cleanMfaCode,
  isCompleteMfaCode,
  resetMfaStep,
  type MfaCardStep,
} from '@/ui/account/mfaCardSteps'
import { EcosystemRequestError, type EcosystemClient } from './ecosystemClient'

type Step = MfaCardStep<PersonMfaSetupResponse>

function errorMessage(err: unknown): string {
  const map = S.mfa.errors as Record<string, string>
  if (err instanceof EcosystemRequestError) return map[err.code] ?? S.mfa.errors.request_failed
  return S.mfa.errors.request_failed
}

/** The status read failed: an unreachable server says so, anything else says the state is unknown. */
function describeStatusError(err: unknown): string {
  if (err instanceof EcosystemRequestError && err.code === 'ecosystem.offline')
    return S.ecosystem.offline
  return S.ecosystem.mfa.statusLoadFailed
}

/**
 * Account-door MFA on `/pro/compte`. Same UX as the facility profile card; secret on `persons`,
 * challenge gates `/ecosystem/login`.
 */
export function AccountMfaCard({ client }: { client: EcosystemClient }) {
  // Surface a failed status read: hiding it conflates "MFA off" with "server unreachable".
  const loadStatus = useCallback((): Promise<PersonMfaStatusResponse> => client.mfaStatus(), [client])
  const {
    data: status,
    loadError,
    reload,
  } = useLoadable(loadStatus, {
    describeError: describeStatusError,
  })
  const [step, setStep] = useState<Step>({ kind: 'idle' })
  const [code, setCode] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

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

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!isCompleteMfaCode(code)) {
      setError(S.mfa.errors['auth.mfa_invalid'])
      return
    }
    if (step.kind === 'proveCurrent') {
      await run(async () => {
        begin({ kind: 'confirm', setup: await client.setupMfa(code) })
      })
    } else if (step.kind === 'confirm') {
      await run(async () => {
        await client.confirmMfa(code)
        begin({ kind: 'idle' })
        setNotice(S.ecosystem.mfa.confirmed)
        await reload()
      })
    } else if (step.kind === 'disable') {
      await run(async () => {
        await client.disableMfa(code)
        begin({ kind: 'idle' })
        setNotice(S.ecosystem.mfa.disabled)
        await reload()
      })
    }
  }

  const heading = (
    <SectionHeading size="lg" title={S.ecosystem.mfa.title} description={S.ecosystem.mfa.hint} />
  )
  if (loadError)
    return (
      <LoadErrorCard
        title={<div className="mb-4">{heading}</div>}
        message={loadError}
        onRetry={() => void reload()}
      />
    )
  if (!status) return null

  return (
    <section className="flex flex-col gap-4">
      {heading}
      <p className="flex items-start gap-2" role="status">
        <span className="flex h-6 shrink-0 items-center">
          {status.enrolled ? (
            <ShieldCheck size={18} className="text-ok" aria-hidden />
          ) : (
            <ShieldOff size={18} className="text-muted" aria-hidden />
          )}
        </span>
        <span>{status.enrolled ? S.mfa.statusActive : S.mfa.statusInactive}</span>
      </p>
      {notice ? (
        <Alert tone="success" icon={<CircleCheck size={16} aria-hidden />}>
          {notice}
        </Alert>
      ) : null}
      {step.kind === 'idle' ? (
        <div className="flex flex-wrap gap-2">
          {status.enrolled ? (
            <>
              <Button isDisabled={busy} onPress={() => begin({ kind: 'proveCurrent' })}>
                {S.mfa.replace}
              </Button>
              <Button variant="quiet" isDisabled={busy} onPress={() => begin({ kind: 'disable' })}>
                <span className="text-alert">{S.ecosystem.mfa.disable}</span>
              </Button>
            </>
          ) : (
            <Button
              isDisabled={busy}
              onPress={() =>
                void run(async () => {
                  begin({ kind: 'confirm', setup: await client.setupMfa() })
                })
              }
            >
              {S.ecosystem.mfa.enable}
            </Button>
          )}
        </div>
      ) : (
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
          {step.kind === 'confirm' ? (
            <>
              <p className="text-sm text-muted">{S.mfa.confirmHint}</p>
              <MfaSecretReveal otpauthUrl={step.setup.otpauthUrl} totpSecret={step.setup.totpSecret} />
            </>
          ) : (
            <p className="text-sm text-muted">
              {step.kind === 'proveCurrent' ? S.mfa.currentCodeHint : S.mfa.disableHint}
            </p>
          )}
          <Field
            label={S.mfa.codeLabel}
            value={code}
            onChange={(value) => setCode(cleanMfaCode(value))}
            autoComplete="one-time-code"
            inputMode="numeric"
            autoFocus
          />
          {error ? (
            <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
              {error}
            </Alert>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" isDisabled={busy || code.length !== 6}>
              {S.mfa.continue}
            </Button>
            <Button variant="quiet" isDisabled={busy} onPress={() => begin({ kind: 'idle' })}>
              {S.common.cancel}
            </Button>
          </div>
        </form>
      )}
      {step.kind === 'idle' && error ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {error}
        </Alert>
      ) : null}
    </section>
  )
}
