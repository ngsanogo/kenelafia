import { LEGAL_DOCS, legalPath } from '@/legal/paths'
import { P } from './strings'

/** Footer links to the four public legal documents — quiet, one row when the page is wide enough. */
export function LegalLinks({ className = '' }: { className?: string }) {
  return (
    <nav aria-label={P.legal.navLabel} className={className}>
      <ul className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {LEGAL_DOCS.map((slug) => (
          <li key={slug}>
            <a
              href={legalPath(slug)}
              className="text-muted no-underline transition-colors hover:text-ink hover:underline hover:underline-offset-2"
            >
              {P.legal.links[slug]}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  )
}
