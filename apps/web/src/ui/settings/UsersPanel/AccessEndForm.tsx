import { useState, type FormEvent } from 'react'
import { isIsoDate } from '@kenelafia/api-contract'
import type { User } from '@kenelafia/domain/entities'
import { Alert, Button } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { setAccessEnd } from '@/auth/userManagement'
import { DateInput } from '../DateInput'

/** Set, move or remove the last day a temporary account may sign in. */
export function AccessEndForm({
  rt,
  session,
  target,
  onDone,
  onCancel,
}: {
  rt: AppRuntime
  session: Session
  target: User
  onDone: (name: string, accessEndsOn: string | null) => void
  onCancel: () => void
}) {
  const [day, setDay] = useState(target.accessEndsOn ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function save(next: string | null) {
    setError(null)
    if (next !== null && !isIsoDate(next)) return setError(S.settings.usersAccessEndInvalid)
    setBusy(true)
    try {
      const res = await setAccessEnd(rt, session, target.id, next)
      if (!res.ok) {
        setError(
          res.reason === 'invalid-date' ? S.settings.usersAccessEndInvalid : S.settings.usersError,
        )
        return
      }
      onDone(target.name, next)
    } finally {
      setBusy(false)
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    void save(day)
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold text-ink">
        {fmt(S.settings.usersAccessEndFor, { name: target.name })}
      </h3>
      <p className="text-sm text-muted">{S.settings.usersAccessEndHint}</p>
      <div className="max-w-xs">
        <DateInput label={S.settings.usersAccessEndDay} value={day} onChange={setDay} />
      </div>
      {error ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" isPending={busy} isDisabled={busy || day.length === 0}>
          {S.settings.usersAccessEndSave}
        </Button>
        {target.accessEndsOn ? (
          <Button type="button" variant="quiet" isDisabled={busy} onPress={() => void save(null)}>
            {S.settings.usersAccessEndClear}
          </Button>
        ) : null}
        <Button type="button" variant="quiet" onPress={onCancel}>
          {S.common.cancel}
        </Button>
      </div>
    </form>
  )
}
