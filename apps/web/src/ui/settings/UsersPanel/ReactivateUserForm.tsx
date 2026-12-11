import { useState, type FormEvent } from 'react'
import { Alert, Button, Field } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { reactivateUser } from '@/auth/userManagement'
import { passwordValidationMessage } from '@/auth/passwordForm'
import type { User } from '@kenelafia/domain/entities'

export function ReactivateUserForm({
  rt,
  session,
  target,
  onDone,
  onCancel,
}: {
  rt: AppRuntime
  session: Session
  target: User
  onDone: (name: string) => void
  onCancel: () => void
}) {
  const [password, setPassword] = useState('')
  const [passwordConfirm, setPasswordConfirm] = useState('')
  const [adminPassword, setAdminPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    const pwError = passwordValidationMessage(password, passwordConfirm)
    if (pwError) return setError(pwError)
    setBusy(true)
    try {
      const res = await reactivateUser(rt, session, adminPassword, target.id, password)
      if (!res.ok) {
        setError(
          res.reason === 'wrong-password'
            ? S.settings.usersWrongPassword
            : res.reason === 'username-taken'
              ? S.settings.usersUsernameTaken
              : S.settings.usersError,
        )
        return
      }
      onDone(res.user.name)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <div>
        <h3 className="text-sm font-semibold text-ink">
          {fmt(S.settings.usersReactivateFor, { name: target.name })}
        </h3>
        <p className="mt-1 text-sm text-muted">{S.settings.usersReactivateHint}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={S.settings.usersNewPassword}
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          autoFocus
        />
        <Field
          label={S.settings.usersNewPasswordConfirm}
          type="password"
          value={passwordConfirm}
          onChange={setPasswordConfirm}
          autoComplete="new-password"
        />
      </div>
      <Field
        label={S.settings.usersAdminPassword}
        description={S.settings.usersAdminPasswordHint}
        type="password"
        value={adminPassword}
        onChange={setAdminPassword}
        autoComplete="current-password"
      />
      {error ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" isPending={busy} isDisabled={busy || adminPassword.length === 0}>
          {S.settings.usersReactivate}
        </Button>
        <Button type="button" variant="quiet" onPress={onCancel}>
          {S.common.cancel}
        </Button>
      </div>
    </form>
  )
}
