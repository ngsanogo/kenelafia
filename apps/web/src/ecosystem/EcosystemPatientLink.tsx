import { useState, type FormEvent } from 'react'
import { AlertTriangle, CircleCheck } from 'lucide-react'
import { Alert, Button, Card, Field } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { FacilityHttpError } from '@/api/facility'

function messageFor(code: string): string {
  if (code === 'ecosystem.unknown_account') return S.ecosystem.unknownAccount
  if (code === 'ecosystem.link_conflict') return S.ecosystem.conflict
  if (code === 'ecosystem.not_linked') return S.ecosystem.sharedUnlinkedPatient
  return S.ecosystem.offline
}

/** Desk action: attach this establishment's chart to the patient's single account. */
export function EcosystemPatientLink({ onLink }: { onLink: (login: string) => Promise<void> }) {
  const [login, setLogin] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await onLink(login)
      setNotice(S.ecosystem.linkPatientDone)
      setLogin('')
    } catch (err) {
      const code = err instanceof FacilityHttpError ? err.code : 'request_failed'
      setError(messageFor(code))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={S.ecosystem.linkPatientTitle} description={S.ecosystem.linkPatientHint}>
      <form className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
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
        <Button type="submit" className="self-start" isDisabled={busy || !login.trim()}>
          {S.ecosystem.linkPatient}
        </Button>
      </form>
    </Card>
  )
}
