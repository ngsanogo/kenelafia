import { lazy, Suspense, useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  SPECIALTIES,
  parseDirectoryQuery,
  type AcceptedPaymentMethod,
  type BoundingBox,
  type DirectoryEntry,
  type DirectoryQuery,
  type DirectoryResponse,
  type Specialty,
} from '@kenelafia/api-contract'
import type { DirectoryApi } from './api'
import { BookingApiError } from './api'
import { errorText } from './errors'
import { clockTime, longDay, specialtyLabel } from './format'
import { PrivacyFooter } from './PrivacyFooter'
import { PublicChrome } from './PublicChrome'
import { rememberDirectorySearch } from './navMemory'
import { bookingPath, directoryQueryFromSearch, directorySearchPath, profilePath } from './route'
import { P, fmt } from './strings'
import { ButtonLink, Notice, PrimaryButton } from './ui'

const DirectoryMap = lazy(() => import('./DirectoryMap'))

type ResultsView = 'list' | 'map'

export function DirectoryPage({ api }: { api: DirectoryApi }) {
  const [query, setQuery] = useState<DirectoryQuery>(() =>
    directoryQueryFromSearch(window.location.search),
  )
  const [city, setCity] = useState(query.city ?? '')
  const [specialty, setSpecialty] = useState<string>(query.specialty ?? '')
  const [answer, setAnswer] = useState<DirectoryResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<ResultsView>(() => (query.box ? 'map' : 'list'))
  const [viewBounds, setViewBounds] = useState<BoundingBox | null>(null)

  const heading = resultsHeading(query)

  useEffect(() => {
    document.title = heading
  }, [heading])

  const run = useCallback(
    async (next: DirectoryQuery) => {
      setBusy(true)
      setError(null)
      rememberDirectorySearch(next)
      try {
        setAnswer(await api.search(next))
      } catch (err) {
        setError(errorText(err instanceof BookingApiError ? err.code : 'failed'))
      } finally {
        setBusy(false)
      }
    },
    [api],
  )

  useEffect(() => {
    void run(query)
  }, [run, query])

  function submit(event: FormEvent) {
    event.preventDefault()
    const next = parseDirectoryQuery({ city, specialty }) ?? {}
    window.history.replaceState(null, '', directorySearchPath(next))
    setQuery(next)
  }

  function searchThisArea() {
    if (!viewBounds) return
    const next = parseDirectoryQuery({
      specialty,
      north: String(viewBounds.north),
      south: String(viewBounds.south),
      east: String(viewBounds.east),
      west: String(viewBounds.west),
    }) ?? { box: viewBounds }
    // Area search replaces city: the map viewport is the place filter.
    setCity('')
    window.history.replaceState(null, '', directorySearchPath(next))
    setQuery(next)
  }

  const mapped =
    answer?.entries.filter((e) => e.latitude !== undefined && e.longitude !== undefined).length ?? 0

  return (
    <PublicChrome bare>
      <div className="sticky top-28 z-banner border-b border-line bg-surface sm:top-14">
        <form onSubmit={submit} role="search" className="mx-auto flex w-full max-w-3xl px-4 py-2">
          <div className="flex w-full flex-col rounded-lg border border-line bg-page p-2 shadow-overlay focus-within:border-accent sm:flex-row sm:items-center">
            <div className="relative flex min-w-0 flex-1 items-center">
              <select
                aria-label={P.directory.specialty}
                value={specialty}
                onChange={(e) => setSpecialty(e.target.value)}
                className="min-h-12 w-full appearance-none border-0 bg-transparent px-3 pr-8 text-base text-ink outline-none"
              >
                <option value="">{P.directory.anySpecialty}</option>
                {SPECIALTIES.map((code) => (
                  <option key={code} value={code}>
                    {specialtyLabel(code)}
                  </option>
                ))}
              </select>
              <span
                aria-hidden
                className="pointer-events-none absolute top-1/2 right-3 size-2 -translate-y-[60%] rotate-45 border-r-2 border-b-2 border-current text-muted"
              />
            </div>
            <div aria-hidden className="mx-3 h-px bg-line sm:hidden" />
            <div aria-hidden className="hidden w-px self-stretch bg-line sm:block" />
            <input
              aria-label={P.home.where}
              value={city}
              onChange={(e) => setCity(e.target.value)}
              autoComplete="address-level2"
              maxLength={80}
              placeholder={P.home.wherePlaceholder}
              className="min-h-12 min-w-0 flex-1 border-0 bg-transparent px-3 text-base text-ink outline-none placeholder:text-muted"
            />
            <PrimaryButton
              type="submit"
              disabled={busy}
              className="w-full shrink-0 sm:w-auto sm:min-w-36"
            >
              {busy ? P.directory.searching : P.directory.search}
            </PrimaryButton>
          </div>
        </form>
      </div>

      <main
        aria-busy={busy || undefined}
        className={
          view === 'map'
            ? 'mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8'
            : 'mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-4 py-8'
        }
      >
        <p>
          <a
            href="/"
            className="text-sm font-medium text-ink no-underline underline-offset-2 hover:underline"
          >
            ‹ {P.backToHome}
          </a>
        </p>
        <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex flex-col gap-1">
            <h1 className="text-xl font-semibold tracking-tight text-ink sm:text-2xl">{heading}</h1>
            {busy && !answer ? (
              <p className="text-sm text-muted" role="status" aria-live="polite">
                {P.directory.searching}
              </p>
            ) : answer && !error ? (
              <p className="text-sm text-muted" aria-live="polite">
                {answer.entries.length === 1
                  ? P.directory.resultsOne
                  : fmt(P.directory.resultsMany, { n: answer.entries.length })}
                {view === 'map' && mapped < (answer.entries.length ?? 0)
                  ? ` · ${fmt(P.directory.onMap, { n: mapped })}`
                  : ''}
              </p>
            ) : (
              <p className="text-sm text-muted">{P.directory.intro}</p>
            )}
          </div>
          <div
            className="flex rounded-lg border border-line p-1"
            role="group"
            aria-label={P.directory.viewMode}
          >
            <button
              type="button"
              className={viewToggleClass(view === 'list')}
              aria-pressed={view === 'list'}
              onClick={() => setView('list')}
            >
              {P.directory.viewList}
            </button>
            <button
              type="button"
              className={viewToggleClass(view === 'map')}
              aria-pressed={view === 'map'}
              onClick={() => setView('map')}
            >
              {P.directory.viewMap}
            </button>
          </div>
        </header>

        {error ? <Notice tone="error">{error}</Notice> : null}

        {view === 'map' ? (
          <section className="flex flex-col gap-3" aria-live="polite">
            {answer && !error && answer.entries.length === 0 ? (
              <Results answer={answer} query={query} />
            ) : (
              <>
                {viewBounds ? (
                  <div className="flex flex-wrap items-center gap-3">
                    <PrimaryButton type="button" disabled={busy} onClick={searchThisArea}>
                      {P.directory.searchArea}
                    </PrimaryButton>
                    <p className="text-sm text-muted">{P.directory.searchAreaHint}</p>
                  </div>
                ) : null}
                <Suspense fallback={<p className="text-sm text-muted">{P.directory.mapLoading}</p>}>
                  <DirectoryMap
                    entries={answer?.entries ?? []}
                    box={query.box}
                    onBounds={setViewBounds}
                  />
                </Suspense>
                {answer?.truncated ? <Notice tone="info">{P.directory.truncated}</Notice> : null}
              </>
            )}
          </section>
        ) : null}

        {view === 'list' && answer && !error ? <Results answer={answer} query={query} /> : null}

        <PrivacyFooter controller={null} />
      </main>
    </PublicChrome>
  )
}

function viewToggleClass(active: boolean): string {
  return active
    ? 'min-h-11 rounded-md bg-ink px-3 text-sm font-medium text-on-accent'
    : 'min-h-11 rounded-md px-3 text-sm font-medium text-ink hover:bg-fill'
}

function resultsHeading(query: DirectoryQuery): string {
  const specialty = query.specialty ? specialtyLabel(query.specialty) : undefined
  if (query.box) {
    if (specialty) return fmt(P.directory.headingSpecialtyArea, { specialty })
    return P.directory.headingArea
  }
  if (specialty && query.city)
    return fmt(P.directory.headingSpecialtyCity, { specialty, city: query.city })
  if (specialty) return fmt(P.directory.headingSpecialty, { specialty })
  if (query.city) return fmt(P.directory.headingCity, { city: query.city })
  return P.directory.title
}

function Results({ answer, query }: { answer: DirectoryResponse; query: DirectoryQuery }) {
  if (answer.entries.length === 0) {
    return (
      <div role="status" className="flex flex-col gap-4 rounded-lg border border-line bg-fill px-5 py-8">
        <div className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold text-ink">{P.directory.noneTitle}</h2>
          <p className="text-base text-ink">{P.directory.none}</p>
          <p className="text-base text-muted">{P.directory.noneBody}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <a
            href="/"
            className="inline-flex min-h-12 items-center justify-center rounded-md bg-accent px-5 text-base font-medium text-on-accent no-underline transition-colors hover:bg-accent-hover"
          >
            {P.directory.noneHome}
          </a>
          <a
            href="/professionnels"
            className="inline-flex min-h-12 items-center justify-center rounded-md border border-line bg-surface px-5 text-base font-medium text-ink no-underline transition-colors hover:bg-fill"
          >
            {P.directory.nonePro}
          </a>
        </div>
      </div>
    )
  }
  return (
    <section className="flex flex-col gap-0" aria-live="polite">
      <ul className="flex flex-col divide-y divide-line border-y border-line">
        {answer.entries.map((entry) => (
          <li key={entry.siteId}>
            <Card entry={entry} highlight={query.specialty} />
          </li>
        ))}
      </ul>
      {answer.truncated ? (
        <div className="pt-4">
          <Notice tone="info">{P.directory.truncated}</Notice>
        </div>
      ) : null}
    </section>
  )
}

function Card({ entry, highlight }: { entry: DirectoryEntry; highlight?: Specialty }) {
  const specialties = orderedSpecialties(entry.specialties, highlight)
  const bookable = Boolean(entry.firstOpening)
  return (
    <article className="flex flex-col gap-4 py-5 sm:flex-row sm:items-start sm:justify-between sm:gap-8">
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <h2 className="text-lg font-semibold text-ink">
          <a
            href={profilePath(entry.siteId)}
            className="text-ink no-underline underline-offset-2 hover:text-accent hover:underline"
          >
            {entry.siteName}
          </a>
        </h2>
        {entry.address || entry.city ? (
          <p className="text-sm text-muted">{[entry.address, entry.city].filter(Boolean).join(', ')}</p>
        ) : null}
        {specialties.length > 0 ? (
          <ul className="flex flex-wrap gap-2" aria-label={P.directory.specialty}>
            {specialties.map((code) => (
              <li
                key={code}
                className={
                  code === highlight
                    ? 'rounded-md bg-accent px-2 py-1 text-xs font-medium text-on-accent'
                    : 'rounded-md bg-fill px-2 py-1 text-xs font-medium text-ink'
                }
              >
                {specialtyLabel(code)}
              </li>
            ))}
          </ul>
        ) : null}
        {entry.paymentMethods.length > 0 ? (
          <ul className="flex flex-wrap gap-2" aria-label={P.paymentTitle}>
            {entry.paymentMethods.map((method) => (
              <li key={method} className="text-xs text-muted">
                {paymentLabel(method)}
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="flex w-full shrink-0 flex-col gap-2 sm:w-64">
        {bookable && entry.firstOpening ? (
          <>
            <a
              href={bookingPath(entry.siteId)}
              className="flex flex-col gap-1 rounded-md bg-fill px-4 py-3 no-underline transition-colors hover:bg-fill-strong"
            >
              <span className="text-xs font-medium text-muted">{P.directory.nextSlot}</span>
              <span className="text-base font-semibold text-accent">
                {fmt(P.directory.firstOpening, {
                  date: longDay(entry.firstOpening.slice(0, 10)),
                  time: clockTime(entry.firstOpening),
                })}
              </span>
            </a>
            <ButtonLink tone="primary" href={bookingPath(entry.siteId)} className="w-full">
              {P.profile.book}
            </ButtonLink>
          </>
        ) : (
          <>
            <p className="rounded-md bg-fill px-4 py-3 text-sm text-muted">{P.directory.noOpening}</p>
            <ButtonLink tone="primary" href={profilePath(entry.siteId)} className="w-full">
              {P.directory.profile}
            </ButtonLink>
          </>
        )}
      </div>
    </article>
  )
}

function orderedSpecialties(specialties: readonly Specialty[], highlight?: Specialty): Specialty[] {
  if (!highlight || !specialties.includes(highlight)) return [...specialties]
  return [highlight, ...specialties.filter((s) => s !== highlight)]
}

function paymentLabel(method: AcceptedPaymentMethod): string {
  return (P.payment as Record<string, string>)[method] ?? method
}
