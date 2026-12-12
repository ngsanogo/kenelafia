import { useCallback, useState, type FormEvent } from 'react'
import { AlertTriangle, CircleCheck } from 'lucide-react'
import { Alert, Button, Card, Field, NativeSelect } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { listActiveUsers } from '@/auth/session'
import { useLoadEffect } from '@/ui/common/useLoadEffect'
import { FacilityHttpError, linkMembershipAccount } from '@/api/facility'
import type { User } from '@kenelafia/domain/entities'
import { roleLabel } from '@/auth/roleLabel'

function messageFor(code: string): string {
  if (code === 'ecosystem.unknown_account') return S.ecosystem.unknownAccount
  if (code === 'ecosystem.membership_conflict') return S.ecosystem.conflict
  return S.ecosystem.offline
}

/**
 * An administrator attaches a workstation account to the person's single login; the person then
 * confirms it from their own account.
 */
export function EcosystemMembershipCard({
  rt,
  siteId,
  accountsRead = 0,
}: {
  rt: AppRuntime
  siteId: string
  /** Moves when the accounts panel beside this card reads its list again. */
  accountsRead?: number
}) {
  const [users, setUsers] = useState<User[] | null>(null)
  const [facilityUserId, setFacilityUserId] = useState('')
  const [login, setLogin] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const loadUsers = useCallback(async () => {
    const list = await listActiveUsers(rt)
    setUsers(list)
    setFacilityUserId((current) => current || list[0]?.id || '')
  }, [rt])
  useLoadEffect(loadUsers, [accountsRead])

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await linkMembershipAccount(siteId, facilityUserId, login)
      setNotice(S.ecosystem.linkMembershipDone)
      setLogin('')
    } catch (err) {
      const code = err instanceof FacilityHttpError ? err.code : 'request_failed'
      setError(messageFor(code))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={S.ecosystem.linkMembershipTitle} description={S.ecosystem.linkMembershipHint}>
      <form className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
        <NativeSelect
          label={S.ecosystem.facilityUser}
          value={facilityUserId}
          onChange={(event) => setFacilityUserId(event.target.value)}
        >
          {(users ?? []).map((user) => (
            <option key={user.id} value={user.id}>
              {user.name} · {roleLabel(user.role)}
            </option>
          ))}
        </NativeSelect>
        <Field label={S.ecosystem.login} value={login} onChange={setLogin} autoComplete="off" />
        {notice ? (
          <Alert tone="success" icon={<CircleCheck size={16} aria-hidden />}>
            {notice}
          </Alert>
        ) : null}
        {error ? (
          <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
            {error}
          </Alert>
        ) : null}
        <Button
          type="submit"
          className="self-start"
          isDisabled={busy || !login.trim() || !facilityUserId}
        >
          {S.ecosystem.linkMembership}
        </Button>
      </form>
    </Card>
  )
}
