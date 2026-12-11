import { LEGAL_DOCS, legalPath, type LegalDoc } from '@/legal/paths'
import { S } from '@/i18n'

const LABEL: Record<LegalDoc, () => string> = {
  mentions: () => S.privacy.legalMentions,
  confidentialite: () => S.privacy.more,
  cookies: () => S.privacy.legalCookies,
  cgu: () => S.privacy.legalTerms,
}

/** Links to the public legal pack on the patient bundle — used from clinical doors and `/pro/compte`. */
export function LegalLinks({ className = '' }: { className?: string }) {
  return (
    <nav aria-label={S.privacy.legalNav} className={className}>
      <ul className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        {LEGAL_DOCS.map((slug) => (
          <li key={slug}>
            <a
              href={legalPath(slug)}
              className="font-medium text-ink underline underline-offset-2 transition-colors hover:text-muted"
            >
              {LABEL[slug]()}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  )
}
