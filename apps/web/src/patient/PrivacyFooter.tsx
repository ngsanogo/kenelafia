import { LegalLinks } from './LegalLinks'
import { P, fmt } from './strings'

/** Privacy stub when a facility is known, then legal links — not a second chrome toolbar. */
export function PrivacyFooter({ controller }: { controller: string | null }) {
  return (
    <footer className="mt-auto flex flex-col gap-3 border-t border-line pt-6 text-sm text-muted">
      {controller ? (
        <div className="flex flex-col gap-1">
          <p className="font-medium text-ink">{P.privacy.title}</p>
          <p>{fmt(P.privacy.controller, { name: controller })}</p>
          <p>{P.privacy.body}</p>
          <p>{P.privacy.sms}</p>
          <p>
            <a
              href="/legal/confidentialite"
              className="font-medium text-ink underline underline-offset-2"
            >
              {P.privacy.more}
            </a>
          </p>
        </div>
      ) : null}
      <LegalLinks />
    </footer>
  )
}
