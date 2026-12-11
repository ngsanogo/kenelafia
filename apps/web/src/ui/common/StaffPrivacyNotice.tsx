import { S } from '@/i18n'
import { LegalLinks } from './LegalLinks'

/**
 * Staff-facing privacy notice: access journal + aggregated telemetry, with links to the public
 * legal pack. Shown on facility sign-in and in Settings → Data protection.
 */
export function StaffPrivacyNotice({ compact = false }: { compact?: boolean }) {
  return (
    <aside className="flex flex-col gap-2 text-sm text-muted" aria-label={S.staffPrivacy.title}>
      <p className="font-semibold text-ink">{S.staffPrivacy.title}</p>
      <p>{S.staffPrivacy.body}</p>
      {compact ? null : <p>{S.staffPrivacy.counselNote}</p>}
      <LegalLinks />
    </aside>
  )
}
