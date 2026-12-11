import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { AlertTriangle } from 'lucide-react'
import { Alert, Button, Field, ModalShell } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { FacilityHttpError } from '@/api/facility'
import { reprovePersonSession } from '@/sync/personSessionRenewal'

export interface StepUpRequest {
  siteId: string
  username: string
  /** Optional override of the dialog body; defaults to the shared MFA step-up hint. */
  hint?: string
}

type Ask = (req: StepUpRequest) => Promise<boolean>

const StepUpContext = createContext<Ask | null>(null)

/**
 * App-wide password re-proof host for `auth.step_up_required`.
 *
 * Sensitive facility routes refuse after the person JWT's freshness window; this dialog collects
 * the password once, mints a fresh person session via {@link reprovePersonSession}, and resolves
 * so the caller can retry. Mounted next to {@link ConfirmProvider} at the root.
 */
export function StepUpProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<StepUpRequest | null>(null)
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const resolveRef = useRef<((ok: boolean) => void) | null>(null)

  const ask = useCallback<Ask>(
    (req) =>
      new Promise<boolean>((resolve) => {
        resolveRef.current = resolve
        setPassword('')
        setError(null)
        setBusy(false)
        setPending(req)
      }),
    [],
  )

  const settle = useCallback((ok: boolean) => {
    const resolve = resolveRef.current
    resolveRef.current = null
    setPending(null)
    setPassword('')
    setError(null)
    setBusy(false)
    resolve?.(ok)
  }, [])

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (!pending || !password || busy) return
    setBusy(true)
    setError(null)
    try {
      const ok = await reprovePersonSession(pending.siteId, {
        username: pending.username,
        password,
      })
      if (!ok) {
        setError(S.mfa.errors['auth.step_up_required'])
        setBusy(false)
        return
      }
      settle(true)
    } catch {
      setError(S.mfa.errors.request_failed)
      setBusy(false)
    }
  }

  return (
    <StepUpContext.Provider value={ask}>
      {children}
      {pending ? (
        <ModalShell
          onClose={() => settle(false)}
          title={S.mfa.stepUpTitle}
          description={pending.hint ?? S.mfa.stepUpHint}
          size="sm"
        >
          <form onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
            <Field
              label={S.login.password}
              type="password"
              value={password}
              onChange={setPassword}
              autoComplete="current-password"
              autoFocus
            />
            {error ? (
              <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
                {error}
              </Alert>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="quiet" isDisabled={busy} onPress={() => settle(false)}>
                {S.common.cancel}
              </Button>
              <Button type="submit" variant="primary" isPending={busy} isDisabled={busy || !password}>
                {S.mfa.stepUpSubmit}
              </Button>
            </div>
          </form>
        </ModalShell>
      ) : null}
    </StepUpContext.Provider>
  )
}

/**
 * Promise-based step-up. Outside a provider (isolated unit tests) returns false — the action
 * stays refused rather than inventing a password prompt.
 */
export function useStepUp(): Ask {
  return useContext(StepUpContext) ?? (() => Promise.resolve(false))
}

/**
 * Run `action`; on `auth.step_up_required`, ask for a password once and retry exactly once.
 * Other errors and a cancelled / failed re-proof propagate as thrown.
 * `req` may be a thunk so callers resolve the username only when a re-proof is actually needed.
 */
export async function runWithStepUp<T>(
  ask: Ask,
  req: StepUpRequest | (() => StepUpRequest),
  action: () => Promise<T>,
): Promise<T> {
  try {
    return await action()
  } catch (err) {
    if (!(err instanceof FacilityHttpError) || err.code !== 'auth.step_up_required') throw err
    const resolved = typeof req === 'function' ? req() : req
    const proved = await ask(resolved)
    if (!proved) throw err
    return await action()
  }
}
