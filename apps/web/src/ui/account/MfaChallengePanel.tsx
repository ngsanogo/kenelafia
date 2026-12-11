import { KeyRound } from 'lucide-react'
import { Button, Field } from '@/ui/common/primitives'
import { QrCode } from '../common/QrCode'
import { S } from '@/i18n'

/** A base32 secret in groups of four, so a person typing it by hand keeps their place. */
function groupSecret(secret: string): string {
  return secret.replace(/(.{4})/g, '$1 ').trim()
}

/**
 * A new authenticator secret, shown once: the QR code an app scans, and the same secret as text
 * for an app (or a phone) that cannot scan. Never stored by the browser.
 */
export function MfaSecretReveal({
  otpauthUrl,
  totpSecret,
}: {
  otpauthUrl?: string
  totpSecret?: string
}) {
  if (!otpauthUrl && !totpSecret) return null
  return (
    <div className="flex flex-col items-start gap-3 sm:flex-row">
      {otpauthUrl ? <QrCode value={otpauthUrl} label={S.mfa.qrLabel} /> : null}
      {totpSecret ? (
        <div className="min-w-0">
          <p className="text-sm text-muted">{S.mfa.secretLabel}</p>
          <p className="mt-1 font-mono text-base break-all text-ink" data-testid="mfa-secret">
            {groupSecret(totpSecret)}
          </p>
        </div>
      ) : null}
    </div>
  )
}

/**
 * The second step of a sign-in, whichever door it came through (facility password, or the account
 * entering an establishment): what is asked, the new secret when this is the enrolment, the code,
 * and optionally a passkey button when the person already enrolled one.
 */
export function MfaChallengeFields({
  enroll,
  otpauthUrl,
  totpSecret,
  code,
  onCodeChange,
  webauthnAvailable,
  onPasskey,
  passkeyBusy,
  enrollTitle,
  enrollHint,
  verifyTitle,
  verifyHint,
  codeLabel,
}: {
  enroll: boolean
  otpauthUrl?: string
  totpSecret?: string
  code: string
  onCodeChange: (code: string) => void
  webauthnAvailable?: boolean
  onPasskey?: () => void
  passkeyBusy?: boolean
  /** Override facility door copy (e.g. platform operator console). */
  enrollTitle?: string
  enrollHint?: string
  verifyTitle?: string
  verifyHint?: string
  codeLabel?: string
}) {
  return (
    <div className="flex flex-col gap-4">
      <div>
        <p className="text-base font-semibold text-ink">
          {enroll ? (enrollTitle ?? S.login.mfaEnrollTitle) : (verifyTitle ?? S.login.mfaTitle)}
        </p>
        <p className="mt-1 text-sm text-muted">
          {enroll ? (enrollHint ?? S.login.mfaEnrollHint) : (verifyHint ?? S.login.mfaHint)}
        </p>
      </div>
      {enroll ? <MfaSecretReveal otpauthUrl={otpauthUrl} totpSecret={totpSecret} /> : null}
      {!enroll && webauthnAvailable && onPasskey ? (
        <Button
          data-testid="mfa-passkey"
          isDisabled={passkeyBusy}
          onPress={onPasskey}
          className="w-full"
        >
          <KeyRound size={16} aria-hidden />
          {passkeyBusy ? S.login.mfaPasskeyBusy : S.login.mfaPasskey}
        </Button>
      ) : null}
      <Field
        label={codeLabel ?? S.login.mfaCode}
        value={code}
        onChange={(value) => onCodeChange(value.replace(/\D/g, '').slice(0, 6))}
        autoComplete="one-time-code"
        inputMode="numeric"
        autoFocus
      />
    </div>
  )
}
