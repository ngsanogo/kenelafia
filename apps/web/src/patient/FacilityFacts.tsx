import type { PublicBookingCatalog } from '@kenelafia/api-contract'
import { languageName } from './format'
import { P } from './strings'

/** How to get there, how to pay, which languages: what a patient asks before coming. */
export function FacilityFacts({ catalog }: { catalog: PublicBookingCatalog }) {
  const facts: [string, string][] = []
  if (catalog.accessInfo) facts.push([P.accessTitle, catalog.accessInfo])
  if (catalog.paymentMethods.length > 0) {
    facts.push([P.paymentTitle, catalog.paymentMethods.map((m) => P.payment[m]).join(', ')])
  }
  if (catalog.languages.length > 0) {
    facts.push([P.languagesTitle, catalog.languages.map(languageName).join(', ')])
  }
  if (facts.length === 0) return null
  return (
    <dl className="flex flex-col gap-3">
      {facts.map(([title, text]) => (
        <div key={title} className="flex flex-col gap-1">
          <dt className="text-sm font-medium text-ink">{title}</dt>
          <dd className="whitespace-pre-line text-muted">{text}</dd>
        </div>
      ))}
    </dl>
  )
}
