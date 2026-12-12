import { useId, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Alert, Button, Field, SectionHeading } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { messageFor } from './accountMessages'
import { EcosystemRequestError, type EcosystemClient } from './ecosystemClient'

/**
 * Delete account: confirm what goes vs stays, then re-enter password (server refuses without it).
 */
export function DeleteAccountSection({
  client,
  onDeleted,
}: {
  client: EcosystemClient
  onDeleted: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const titleId = useId()

  async function remove(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await client.deleteAccount(password)
      setPassword('')
      setConfirming(false)
      onDeleted()
    } catch (err) {
      if (!(err instanceof EcosystemRequestError)) setError(S.ecosystem.offline)
      // Password-only form — use the password-incorrect sentence, not "identifier or password".
      else if (err.code === 'auth.invalid_credentials') {
        setError(S.ecosystem.entryErrors['auth.invalid_credentials'])
      } else setError(messageFor(err.code))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex flex-col gap-4">
      {!confirming ? (
        <>
          <SectionHeading
            size="lg"
            title={S.ecosystem.deleteAccount}
            description={S.ecosystem.deleteAccountHint}
          />
          <Button
            variant="quiet"
            className="-ml-4 self-start"
            onPress={() => {
              setConfirming(true)
              setError(null)
            }}
          >
            <span className="text-alert">{S.ecosystem.deleteAccount}</span>
          </Button>
        </>
      ) : (
        <form
          aria-labelledby={titleId}
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (password) void remove()
          }}
        >
          <h2 id={titleId} className="text-lg font-semibold text-ink">
            {S.ecosystem.deleteAccountConfirmTitle}
          </h2>
          <p>{S.ecosystem.deleteAccountConfirmBody}</p>
          {error ? (
            <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
              {error}
            </Alert>
          ) : null}
          <Field
            label={S.ecosystem.password}
            type="password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            autoFocus
            isRequired
          />
          <div className="flex flex-col gap-2">
            <Button type="submit" variant="danger" size="lg" isDisabled={busy || !password}>
              {busy ? S.ecosystem.busy : S.ecosystem.deleteAccountConfirm}
            </Button>
            <Button
              type="button"
              variant="quiet"
              size="lg"
              isDisabled={busy}
              onPress={() => {
                setConfirming(false)
                setPassword('')
                setError(null)
              }}
            >
              {S.ecosystem.deleteAccountCancel}
            </Button>
          </div>
        </form>
      )}
    </section>
  )
}
