import { useEffect, useState, type ReactNode } from 'react'
import { specialtiesOf, type PublicBookingCatalog } from '@kenelafia/api-contract'
import type { BookingApi } from './api'
import { BookingApiError } from './api'
import { ReachFacility } from './Confirmation'
import { canRetry, errorText } from './errors'
import { FacilityFacts } from './FacilityFacts'
import { clockTime, languageName, longDay, motiveDetail, specialtyLabel, weekdayName } from './format'
import { PrivacyFooter } from './PrivacyFooter'
import { directoryReturnHref } from './navMemory'
import { PublicChrome } from './PublicChrome'
import { bookingPath } from './route'
import { P, fmt } from './strings'
import { ButtonLink, Notice, SecondaryButton } from './ui'

const WEEK = [1, 2, 3, 4, 5, 6, 7] as const

export function ProfilePage({ api }: { api: BookingApi | null }) {
  const [catalog, setCatalog] = useState<PublicBookingCatalog | null>(null)
  const [error, setError] = useState<string | null>(api ? null : 'missing-link')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    document.title = catalog?.siteName ?? P.directory.title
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

  const specialties = catalog
    ? specialtiesOf(catalog.clinicians)
        .map((s) => specialtyLabel(s))
        .filter(Boolean)
    : []

  return (
    <PublicChrome>
      <p>
        <a
          href={directoryReturnHref()}
          className="text-sm font-medium text-ink no-underline underline-offset-2 hover:underline"
        >
          ‹ {P.backToDirectory}
        </a>
      </p>
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold text-ink">{catalog?.siteName ?? ' '}</h1>
        {catalog && (catalog.address || catalog.city) ? (
          <p className="text-muted">{[catalog.address, catalog.city].filter(Boolean).join(', ')}</p>
        ) : null}
        {specialties.length > 0 ? <p className="text-ink">{specialties.join(' · ')}</p> : null}
        {catalog ? <ReachFacility place={catalog} /> : null}
      </header>

      {error ? (
        <div className="flex flex-col gap-3">
          <Notice tone="error">{errorText(error)}</Notice>
          {api && canRetry(error) ? (
            <SecondaryButton onClick={() => setAttempt((n) => n + 1)}>{P.retry}</SecondaryButton>
          ) : null}
        </div>
      ) : !catalog ? (
        <p className="text-muted">{P.loading}</p>
      ) : (
        <>
          <BookCall catalog={catalog} />
          {catalog.presentation ? (
            <Section title={P.profile.presentationTitle}>
              <p className="whitespace-pre-line text-ink">{catalog.presentation}</p>
            </Section>
          ) : null}
          {catalog.openingHours.length > 0 ? <Hours catalog={catalog} /> : null}
          {catalog.clinicians.length > 0 ? <Clinicians catalog={catalog} /> : null}
          {catalog.motives.length > 0 ? (
            <Section title={P.profile.motivesTitle}>
              <ul className="flex flex-col divide-y divide-line">
                {catalog.motives.map((motive) => (
                  <li key={motive.id} className="flex items-baseline justify-between gap-4 py-2">
                    <span className="text-ink">{motive.label}</span>
                    <span className="shrink-0 text-sm text-muted">
                      {motiveDetail(motive, catalog.currency)}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
          <FacilityFacts catalog={catalog} />
        </>
      )}

      <PrivacyFooter
        controller={catalog ? [catalog.siteName, catalog.phone].filter(Boolean).join(' · ') : null}
      />
    </PublicChrome>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold text-ink">{title}</h2>
      {children}
    </section>
  )
}

function BookCall({ catalog }: { catalog: PublicBookingCatalog }) {
  const open = catalog.bookingEnabled && catalog.motives.length > 0
  if (!open) {
    return (
      <section className="flex flex-col gap-2">
        <h2 className="text-xl font-semibold text-ink">{P.closedTitle}</h2>
        <p className="text-ink">{catalog.bookingEnabled ? P.nothingOnline : P.closedBody}</p>
        {catalog.phone ? <p className="text-ink">{fmt(P.callUs, { phone: catalog.phone })}</p> : null}
      </section>
    )
  }
  return (
    <section className="flex flex-col gap-2">
      <ButtonLink tone="primary" href={bookingPath(catalog.siteId)}>
        {P.profile.book}
      </ButtonLink>
      <p className="text-center text-sm text-muted">
        {catalog.firstOpening
          ? fmt(P.profile.firstOpening, {
              date: longDay(catalog.firstOpening.slice(0, 10)),
              time: clockTime(catalog.firstOpening),
            })
          : P.profile.noOpening}
      </p>
    </section>
  )
}

function Hours({ catalog }: { catalog: PublicBookingCatalog }) {
  const byDay = new Map(catalog.openingHours.map((day) => [day.weekday, day.ranges]))
  return (
    <Section title={P.profile.hoursTitle}>
      <dl className="flex flex-col divide-y divide-line">
        {WEEK.map((weekday) => {
          const ranges = byDay.get(weekday)
          return (
            <div key={weekday} className="flex items-baseline justify-between gap-4 py-2">
              <dt className="text-ink first-letter:uppercase">{weekdayName(weekday)}</dt>
              <dd className={ranges ? 'text-ink' : 'text-muted'}>
                {ranges ? ranges.map((r) => `${r.start}–${r.end}`).join(', ') : P.profile.closedDay}
              </dd>
            </div>
          )
        })}
      </dl>
    </Section>
  )
}

function Clinicians({ catalog }: { catalog: PublicBookingCatalog }) {
  return (
    <Section title={P.profile.cliniciansTitle}>
      <ul className="flex flex-col gap-4">
        {catalog.clinicians.map((clinician) => (
          <li key={clinician.id} className="flex flex-col gap-1">
            <p className="font-medium text-ink">{clinician.name}</p>
            <p className="text-sm text-muted">
              {[
                specialtyLabel(clinician.specialty),
                clinician.languages.length > 0
                  ? fmt(P.speaks, { languages: clinician.languages.map(languageName).join(', ') })
                  : undefined,
                clinician.acceptsNewPatients ? P.profile.newPatients : P.profile.knownPatientsOnly,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {clinician.presentation ? (
              <p className="whitespace-pre-line text-sm text-ink">{clinician.presentation}</p>
            ) : null}
          </li>
        ))}
      </ul>
    </Section>
  )
}
