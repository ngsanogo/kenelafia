import { useEffect, useState } from 'react'
import type { PublicBookingCatalog } from '@kenelafia/api-contract'
import type { BookingApi } from './api'
import { BookingApiError } from './api'
import { BookingFunnel } from './BookingFunnel'
import { FacilityFacts } from './FacilityFacts'
import { canRetry, errorText } from './errors'
import { directoryReturnHref } from './navMemory'
import { PrivacyFooter } from './PrivacyFooter'
import { PublicChrome } from './PublicChrome'
import { profilePath } from './route'
import { P, fmt } from './strings'
import { Notice, SecondaryButton } from './ui'

export function BookingPage({ api }: { api: BookingApi | null }) {
  const [catalog, setCatalog] = useState<PublicBookingCatalog | null>(null)
  const [error, setError] = useState<string | null>(api ? null : 'missing-link')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    document.title = catalog ? `${P.pageTitle} – ${catalog.siteName}` : P.pageTitle
  }, [catalog])

  useEffect(() => {
    if (!api) return
    let current = true
    setError(null)
    api
      .catalog()
      .then((answer) => {
        if (current) setCatalog(answer)
      })
      .catch((err: unknown) => {
        if (current) setError(err instanceof BookingApiError ? err.code : 'failed')
      })
    return () => {
      current = false
    }
  }, [api, attempt])

  const open = catalog?.bookingEnabled === true && catalog.motives.length > 0

  return (
    <PublicChrome>
      <header className="flex flex-col gap-1">
        <p className="text-sm text-muted">{P.pageTitle}</p>
        <h1 className="text-2xl font-semibold text-ink">{catalog?.siteName ?? ' '}</h1>
        {catalog && (catalog.address || catalog.city) ? (
          <p className="text-muted">{[catalog.address, catalog.city].filter(Boolean).join(', ')}</p>
        ) : null}
      </header>

      {error ? (
        <div className="flex flex-col gap-4 rounded-lg border border-line bg-fill px-5 py-6">
          <Notice tone="error">{errorText(error)}</Notice>
          {error === 'site.not_found' || error === 'missing-link' ? (
            <p className="text-sm text-muted">{P.errors.siteUnknownHint}</p>
          ) : null}
          {api && canRetry(error) ? (
            <SecondaryButton onClick={() => setAttempt((n) => n + 1)}>{P.retry}</SecondaryButton>
          ) : null}
          <a
            href={directoryReturnHref()}
            className="inline-flex min-h-12 w-fit items-center justify-center rounded-md bg-accent px-5 text-base font-medium text-on-accent no-underline transition-colors hover:bg-accent-hover"
          >
            {P.backToDirectory}
          </a>
        </div>
      ) : !catalog ? (
        <p className="text-muted">{P.loading}</p>
      ) : open ? (
        <BookingFunnel api={api as BookingApi} catalog={catalog} />
      ) : (
        <section className="flex flex-col gap-3">
          <h2 className="text-xl font-semibold text-ink">{P.closedTitle}</h2>
          <p className="text-ink">{catalog.bookingEnabled ? P.nothingOnline : P.closedBody}</p>
          {catalog.phone ? <p className="text-ink">{fmt(P.callUs, { phone: catalog.phone })}</p> : null}
          <a
            href={profilePath(catalog.siteId)}
            className="text-sm font-medium text-ink underline underline-offset-2"
          >
            ‹ {P.backToFacility}
          </a>
        </section>
      )}

      {catalog ? <FacilityFacts catalog={catalog} /> : null}

      <PrivacyFooter
        controller={catalog ? [catalog.siteName, catalog.phone].filter(Boolean).join(' · ') : null}
      />
    </PublicChrome>
  )
}
