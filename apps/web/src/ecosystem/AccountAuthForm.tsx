import { useState } from 'react'
import { accountPasswordIssue, type EcosystemAccount } from '@kenelafia/api-contract'
import { Button, Field, SegmentedControl } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { MfaChallengeFields } from '@/ui/account/MfaChallengePanel'
import { EcosystemRequestError, type EcosystemClient } from './ecosystemClient'
import { mfaChallengeIsGone } from './accountMessages'

type Mode = 'login' | 'register'

/** Login, register, and account-door MFA before a session exists. */
export function AccountAuthForm({
  client,
  busy,
  feedback,
  run,
  onWeakPassword,
  onAuthenticated,
}: {
  client: EcosystemClient
  busy: boolean
  feedback: React.ReactNode
  run: (task: () => Promise<void>) => Promise<void>
  onWeakPassword: () => void
  onAuthenticated: (account: EcosystemAccount, provenPassword: string) => void
}) {
  const [mode, setMode] = useState<Mode>('login')
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  /** Account-door MFA ticket after a successful password when the person is enrolled. */
  const [loginMfaTicket, setLoginMfaTicket] = useState<string | null>(null)
  const [loginMfaCode, setLoginMfaCode] = useState('')

  async function submit(): Promise<void> {
    if (mode === 'register' && accountPasswordIssue(password)) {
      onWeakPassword()
      return
    }
    await run(async () => {
      try {
        const home =
          mode === 'register'
            ? await client.register({ login, password, displayName })
            : await client.login({ login, password })
        onAuthenticated(home, password)
        setPassword('')
        setLoginMfaTicket(null)
      } catch (err) {
        if (
          err instanceof EcosystemRequestError &&
          err.code === 'auth.mfa_required' &&
          err.challenge?.ticket
        ) {
          setLoginMfaTicket(err.challenge.ticket)
          setLoginMfaCode('')
          return
        }
        throw err
      }
    })
  }

  async function submitLoginMfa(): Promise<void> {
    if (!loginMfaTicket) return
    await run(async () => {
      try {
        const home = await client.completeMfa({ ticket: loginMfaTicket, code: loginMfaCode })
        onAuthenticated(home, password)
        setPassword('')
        setLoginMfaTicket(null)
        setLoginMfaCode('')
      } catch (err) {
        if (err instanceof EcosystemRequestError) {
          setLoginMfaCode('')
          // Challenge gone on the server — back to password.
          if (mfaChallengeIsGone(err.code)) setLoginMfaTicket(null)
        }
        throw err
      }
    })
  }

  if (loginMfaTicket) {
    return (
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          void submitLoginMfa()
        }}
      >
        <MfaChallengeFields enroll={false} code={loginMfaCode} onCodeChange={setLoginMfaCode} />
        {feedback}
        <div className="flex flex-col gap-2">
          <Button
            type="submit"
            variant="primary"
            size="lg"
            isDisabled={busy || loginMfaCode.length !== 6}
          >
            {busy ? S.ecosystem.busy : S.mfa.continue}
          </Button>
          <Button
            type="button"
            variant="quiet"
            size="lg"
            isDisabled={busy}
            onPress={() => {
              setLoginMfaTicket(null)
              setLoginMfaCode('')
            }}
          >
            {S.common.cancel}
          </Button>
        </div>
      </form>
    )
  }

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      {/* Two ways in, one form: a choice, not two competing buttons. */}
      <SegmentedControl<Mode>
        aria-label={S.ecosystem.modeLabel}
        size="md"
        options={[
          { id: 'login', label: S.ecosystem.loginTab },
          { id: 'register', label: S.ecosystem.registerTab },
        ]}
        selected={mode}
        onSelect={setMode}
      />
      {/* The submit stays disabled until the required fields are filled; `aria` validation
        keeps an untouched empty field from matching `:invalid` and reading as refused. */}
      <div className="flex flex-col gap-4">
        {mode === 'register' ? (
          <Field
            label={S.ecosystem.displayName}
            value={displayName}
            onChange={setDisplayName}
            autoComplete="name"
            isRequired
            validationBehavior="aria"
          />
        ) : null}
        <Field
          label={S.ecosystem.login}
          value={login}
          onChange={setLogin}
          autoComplete="username"
          isRequired
          validationBehavior="aria"
        />
        <Field
          label={S.ecosystem.password}
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
          isRequired
        />
      </div>
      {feedback}
      <Button
        type="submit"
        variant="primary"
        size="lg"
        isDisabled={busy || !login.trim() || !password || (mode === 'register' && !displayName.trim())}
      >
        {busy
          ? S.ecosystem.busy
          : mode === 'register'
            ? S.ecosystem.submitRegister
            : S.ecosystem.submitLogin}
      </Button>
    </form>
  )
}
