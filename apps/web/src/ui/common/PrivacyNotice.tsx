import { S } from '@/i18n'
import { LegalLinks } from './LegalLinks'

/** Public controller identity shown beside the provisional privacy stub. */
export interface PrivacyController {
  name: string
  phone?: string
  address?: string
  city?: string
}

function addressLine(controller: PrivacyController): string | undefined {
  const parts = [controller.address?.trim(), controller.city?.trim()].filter(
    (p): p is string => p != null && p !== '',
  )
  return parts.length > 0 ? parts.join(', ') : undefined
}

/**
 * Patient-facing privacy notice on `/pro/compte`: a heading and its paragraphs in the second ink, at
 * the foot of the page — no box around it. When `controller` is set, the facility name and public
 * contact (already on site settings) identify the controller of the processing, and the notice
 * speaks of that facility; without one — an account no establishment has attached yet — it speaks
 * of the account and of the facilities that will care for the person.
 */
export function PrivacyNotice({ controller }: { controller?: PrivacyController }) {
  const place = controller ? addressLine(controller) : undefined
  return (
    <aside className="flex flex-col gap-1 text-sm text-muted" aria-label={S.privacy.title}>
      <p className="font-semibold text-ink">{S.privacy.title}</p>
      {controller ? (
        <p>
          <span className="text-ink">{S.privacy.controllerLabel}</span>{' '}
          <span className="text-ink">{controller.name}</span>
          {controller.phone ? (
            <>
              {' · '}
              {controller.phone}
            </>
          ) : null}
          {place ? (
            <>
              {' · '}
              {place}
            </>
          ) : null}
        </p>
      ) : null}
      {controller ? (
        <>
          <p>{S.privacy.body}</p>
          <p>{S.privacy.researchReuse}</p>
        </>
      ) : (
        <p>{S.privacy.accountBody}</p>
      )}
      <LegalLinks className="pt-2" />
    </aside>
  )
}
