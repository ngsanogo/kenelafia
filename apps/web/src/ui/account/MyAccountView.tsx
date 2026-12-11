import { useEffect, useState, type FormEvent } from 'react'
import { AlertTriangle, CircleCheck } from 'lucide-react'
import { Alert, Button, Card, Field } from '@/ui/common/primitives'
import { LanguagePanel } from '../settings/LanguagePanel'
import { AppearancePanel } from '../settings/AppearancePanel'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { userNeedsPasswordSetup } from '@/auth/session'
import { changeOwnPassword, updateOwnDisplayName } from '@/auth/accountSelfService'
import { passwordValidationMessage } from '@/auth/passwordForm'
import { roleLabel } from '@/auth/roleLabel'
import { ProfileMfaCard } from './ProfileMfaCard'

/** What a form's last submit did: an icon and a sentence, in a polite live region. */
function FormNotice({ message, tone }: { message: string; tone: 'success' | 'error' }) {
  const Icon = tone === 'success' ? CircleCheck : AlertTriangle
  return (
    <Alert tone={tone} icon={<Icon size={16} aria-hidden />}>
      {message}
    </Alert>
  )
}

/** Self-service profile and password — every signed-in user. */
export function MyAccountView({
  rt,
  session,
  onSessionUpdate,
}: {
  rt: AppRuntime
  session: Session
  onSessionUpdate: (session: Session) => void
}) {
  const needsPassword = userNeedsPasswordSetup(session.user)

  return (
    <div className="flex max-w-2xl flex-col gap-10">
      <div>
        <h1 className="text-xl font-semibold text-ink">{S.account.title}</h1>
        <p className="mt-1 text-sm text-muted">{S.account.subtitle}</p>
      </div>

      <ProfileCard rt={rt} session={session} onSessionUpdate={onSessionUpdate} />
      <PasswordCard
        rt={rt}
        session={session}
        needsPassword={needsPassword}
        onSessionUpdate={onSessionUpdate}
      />
      <ProfileMfaCard session={session} />
      <AppearancePanel />
      <LanguagePanel />
    </div>
  )
}

function ProfileCard({
  rt,
  session,
  onSessionUpdate,
}: {
  rt: AppRuntime
  session: Session
  onSessionUpdate: (session: Session) => void
}) {
  const [name, setName] = useState(session.user.name)
  const [dirty, setDirty] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (dirty) return
    setName(session.user.name)
  }, [session.user.name, dirty])

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setNotice(null)
    if (!name.trim()) return setError(S.account.errName)
    setBusy(true)
    try {
      const res = await updateOwnDisplayName(rt, session, name)
      if (!res.ok) {
        setError(S.account.errGeneric)
        return
      }
      onSessionUpdate(res.session)
      setDirty(false)
      setNotice(S.account.profileSaved)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={S.account.profileTitle}>
      <dl className="grid gap-x-8 gap-y-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted">{S.account.username}</dt>
          <dd className="mt-1 font-mono text-base text-ink">@{session.user.username}</dd>
        </div>
        <div>
          <dt className="text-muted">{S.account.role}</dt>
          <dd className="mt-1 text-base text-ink">{roleLabel(session.user.role)}</dd>
        </div>
      </dl>
      <p className="mt-2 text-sm text-muted">{S.account.usernameReadonly}</p>

      <form onSubmit={(e) => void submit(e)} className="mt-6 flex flex-col gap-4">
        <Field
          label={S.account.displayName}
          value={name}
          onChange={(v) => {
            setDirty(true)
            setName(v)
          }}
          autoComplete="name"
        />
        {notice ? <FormNotice message={notice} tone="success" /> : null}
        {error ? <FormNotice message={error} tone="error" /> : null}
        <div>
          <Button type="submit" isPending={busy} isDisabled={busy || name.trim() === session.user.name}>
            {S.common.save}
          </Button>
        </div>
      </form>
    </Card>
  )
}

function PasswordCard({
  rt,
  session,
  needsPassword,
  onSessionUpdate,
}: {
  rt: AppRuntime
  session: Session
  needsPassword: boolean
  onSessionUpdate: (session: Session) => void
}) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [newPasswordConfirm, setNewPasswordConfirm] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setNotice(null)
    const pwError = passwordValidationMessage(newPassword, newPasswordConfirm)
    if (pwError) return setError(pwError)
    if (!needsPassword && !currentPassword) return setError(S.account.errCurrentPasswordRequired)

    setBusy(true)
    try {
      const res = await changeOwnPassword(rt, session, currentPassword, newPassword)
      if (!res.ok) {
        setError(res.reason === 'wrong-password' ? S.account.wrongPassword : S.account.errGeneric)
        return
      }
      onSessionUpdate(res.session)
      setCurrentPassword('')
      setNewPassword('')
      setNewPasswordConfirm('')
      // A password that changed here but not on the server leaves the OLD one usable from another
      // workstation. That is a security fact the caregiver has to see, not a sync detail to hide.
      if (res.serverSync === 'failed') {
        setError(S.account.passwordSavedNotOnServer)
        return
      }
      setNotice(needsPassword ? S.account.setupPasswordDone : S.account.passwordSaved)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card
      title={needsPassword ? S.account.setupPasswordTitle : S.account.passwordTitle}
      description={needsPassword ? S.account.setupPasswordHint : S.account.passwordHint}
    >
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
        {!needsPassword ? (
          <Field
            label={S.account.currentPassword}
            type="password"
            value={currentPassword}
            onChange={setCurrentPassword}
            autoComplete="current-password"
          />
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={S.account.newPassword}
            type="password"
            value={newPassword}
            onChange={setNewPassword}
            autoComplete="new-password"
          />
          <Field
            label={S.account.newPasswordConfirm}
            type="password"
            value={newPasswordConfirm}
            onChange={setNewPasswordConfirm}
            autoComplete="new-password"
          />
        </div>
        {notice ? <FormNotice message={notice} tone="success" /> : null}
        {error ? <FormNotice message={error} tone="error" /> : null}
        <div>
          <Button
            type="submit"
            isPending={busy}
            isDisabled={
              busy || newPassword.length === 0 || (!needsPassword && currentPassword.length === 0)
            }
          >
            {needsPassword ? S.account.setupPassword : S.account.changePassword}
          </Button>
        </div>
      </form>
    </Card>
  )
}
