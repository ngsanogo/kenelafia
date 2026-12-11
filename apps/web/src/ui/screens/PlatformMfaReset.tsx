import { useState, type FormEvent } from 'react'
import type { SiteSummary } from '@kenelafia/api-contract'
import { AlertTriangle, CircleCheck } from 'lucide-react'
import { Alert, Button, Field, SectionHeading } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { PlatformHttpError, resetPlatformAdministratorMfa } from '@/api/platform'

/**
 * Operator reset of one facility admin's authenticator (lost phone). Server allows admins of that
 * site only and journals the act on both sides.
 */
export function PlatformMfaReset({ site, onClose }: { site: SiteSummary; onClose: () => void }) {
  const [username, setUsername] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const target = username.trim()
    if (!target) return
    setBusy(true)
    setError(null)
    try {
      await resetPlatformAdministratorMfa(site.siteId, target)
      setDone(fmt(S.platform.console.mfaResetDone, { username: target }))
      setUsername('')
    } catch (err) {
      const map = S.mfa.errors as Record<string, string>
      setError(
        err instanceof PlatformHttpError
          ? (map[err.code] ?? S.mfa.errors.request_failed)
          : S.mfa.errors.request_failed,
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex max-w-lg flex-col gap-3">
      <SectionHeading
        level="h3"
        title={S.platform.console.mfaResetTitle}
        description={fmt(S.platform.console.mfaResetHint, { name: site.name })}
      />
      <Field
        label={S.platform.console.mfaResetUsername}
        value={username}
        onChange={setUsername}
        autoComplete="off"
      />
      {error ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {error}
        </Alert>
      ) : null}
      {done ? (
        <Alert tone="success" icon={<CircleCheck size={16} aria-hidden />}>
          {done}
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" isDisabled={busy || !username.trim()}>
          {S.platform.console.mfaResetSubmit}
        </Button>
        <Button variant="quiet" onPress={onClose}>
          {S.common.cancel}
        </Button>
      </div>
    </form>
  )
}
