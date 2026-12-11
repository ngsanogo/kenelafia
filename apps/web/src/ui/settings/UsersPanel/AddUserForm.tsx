import { useEffect, useState, type FormEvent } from 'react'
import { Alert, Button, Field } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { addUser } from '@/auth/userManagement'
import { passwordValidationMessage } from '@/auth/passwordForm'
import { sanitizeUsername, usernameProblem } from '@kenelafia/api-contract'
import { resolveUsername } from '@/auth/enrollment'
import type { User } from '@kenelafia/domain/entities'
import { RolePicker } from './RoleSelect'

export function AddUserForm({
  rt,
  session,
  onDone,
  onCancel,
}: {
  rt: AppRuntime
  session: Session
  onDone: (name: string) => void
  onCancel: () => void
}) {
  const [name, setName] = useState('')
  const [username, setUsername] = useState('')
  const [usernameTouched, setUsernameTouched] = useState(false)
  const [role, setRole] = useState<User['role']>('Physician')
  const [password, setPassword] = useState('')
  const [passwordConfirm, setPasswordConfirm] = useState('')
  const [adminPassword, setAdminPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (usernameTouched || !name.trim()) return
    void resolveUsername(rt, name).then((suggested) => setUsername(suggested))
  }, [name, usernameTouched, rt])

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!name.trim()) return setError(S.enrollment.errUser)
    if (usernameProblem(username)) return setError(S.enrollment.errUsernameFormat)
    const pwError = passwordValidationMessage(password, passwordConfirm)
    if (pwError) return setError(pwError)
    setBusy(true)
    try {
      const resolvedUsername = await resolveUsername(rt, name, username)
      const res = await addUser(rt, session, adminPassword, {
        name,
        username: resolvedUsername,
        role,
        password,
      })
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
      <Field label={S.settings.usersName} value={name} onChange={setName} autoComplete="off" autoFocus />
      <Field
        label={S.settings.usersUsername}
        value={username}
        onChange={(v) => {
          setUsernameTouched(true)
          setUsername(sanitizeUsername(v))
        }}
        autoComplete="off"
      />
      <RolePicker role={role} onChange={setRole} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={S.settings.usersNewPassword}
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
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
          {S.settings.usersCreate}
        </Button>
        <Button type="button" variant="quiet" onPress={onCancel}>
          {S.common.cancel}
        </Button>
      </div>
    </form>
  )
}
