import { useState, type FormEvent } from 'react'
import { Alert, Button, Field } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { resetUserPassword } from '@/auth/userManagement'
import { passwordValidationMessage } from '@/auth/passwordForm'
import type { User } from '@kenelafia/domain/entities'

export function ResetPasswordForm({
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
      const res = await resetUserPassword(rt, session, adminPassword, target.id, password)
      if (!res.ok) {
        setError(res.reason === 'wrong-password' ? S.settings.usersWrongPassword : S.settings.usersError)
        return
      }
      onDone(target.name)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold text-ink">
        {fmt(S.settings.usersResetPasswordFor, { name: target.name })}
      </h3>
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
          {S.settings.usersResetPassword}
        </Button>
        <Button type="button" variant="quiet" onPress={onCancel}>
          {S.common.cancel}
        </Button>
      </div>
    </form>
  )
}
