import { useState, type FormEvent } from 'react'
import type { User } from '@kenelafia/domain/entities'
import { Alert, Button, Field } from '@/ui/common/primitives'
import { userFacingError } from '@/ui/common/errorMessage'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { setProfessionalNumber } from '@/auth/userManagement'

/** The number printed under the name of someone who prescribes or signs; empty, there is none. */
export function ProfessionalNumberForm({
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
  const [number, setNumber] = useState(target.professionalNumber ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const res = await setProfessionalNumber(rt, session, target.id, number)
      if (res.ok) onDone(target.name)
      else setError(S.settings.usersError)
    } catch (err) {
      setError(userFacingError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold text-ink">
        {fmt(S.settings.usersNumberFor, { name: target.name })}
      </h3>
      <p className="text-sm text-muted">{S.settings.usersNumberHint}</p>
      <div className="max-w-xs">
        <Field
          label={S.settings.usersNumber}
          value={number}
          onChange={setNumber}
          maxLength={PROFESSIONAL_NUMBER_MAX}
          autoComplete="off"
        />
      </div>
      {error ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" isPending={busy} isDisabled={busy}>
          {S.common.save}
        </Button>
        <Button type="button" variant="quiet" onPress={onCancel}>
          {S.common.cancel}
        </Button>
      </div>
    </form>
  )
}

/** Generous for any register, closed against a pasted page. */
const PROFESSIONAL_NUMBER_MAX = 64
