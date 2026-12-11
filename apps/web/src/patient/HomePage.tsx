import { useEffect, useState, type FormEvent } from 'react'
import { SPECIALTIES, parseDirectoryQuery, type Specialty } from '@kenelafia/api-contract'
import { specialtyLabel } from './format'
import { PublicChrome } from './PublicChrome'
import { PrivacyFooter } from './PrivacyFooter'
import { accountPath, directorySearchPath, PROFESSIONALS_PATH } from './route'
import { createDirectoryApi, type DirectoryApi } from './api'
import { P } from './strings'
import { ButtonLink, PrimaryButton } from './ui'

/** Specialties offered as one-tap shortcuts under the search bar. */
const SHORTCUTS: readonly Specialty[] = [
  'general-practice',
  'pediatrics',
  'obstetrics-gynecology',
  'midwifery',
  'dentistry',
  'ophthalmology',
]

/**
 * The public home at `/`: brand, one search bar (specialty + city), sign-in — the
 * structure of a booking portal, on Kéné Lafia's tokens. Submit opens `/annuaire`.
 */
export function HomePage({ directory: given }: { directory?: DirectoryApi }) {
  // One client for the page's life: a client made at each render would re-run the cities request
  // after every answer, a loop the server's rate limit would refuse.
  const [directory] = useState(() => given ?? createDirectoryApi())
  const [city, setCity] = useState('')
  const [specialty, setSpecialty] = useState('')
  // undefined = still loading; ok = listed (possibly empty); offline = request failed.
  const [cities, setCities] = useState<
    { kind: 'ok'; names: readonly string[] } | { kind: 'offline' } | undefined
  >(undefined)

  useEffect(() => {
    document.title = P.home.title
  }, [])

  useEffect(() => {
    let live = true
    directory
      .cities()
      .then((answer) => {
        if (live) setCities({ kind: 'ok', names: answer.cities })
      })
      .catch(() => {
        if (live) setCities({ kind: 'offline' })
      })
    return () => {
      live = false
    }
  }, [directory])

  function go(nextCity: string, nextSpecialty: string) {
    const query = parseDirectoryQuery({ city: nextCity, specialty: nextSpecialty }) ?? {}
    window.location.assign(directorySearchPath(query))
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    go(city, specialty)
  }

  return (
    <PublicChrome bare>
      <main className="flex flex-1 flex-col">
        <section className="public-hero relative overflow-hidden bg-fill">
          <div className="public-hero-glow" aria-hidden />
          <div className="relative mx-auto flex w-full max-w-3xl flex-col items-center gap-10 px-4 py-16 sm:py-24">
            <div className="public-fade-up flex flex-col items-center gap-4 text-center">
              <p className="flex flex-col items-center gap-4 text-2xl font-semibold tracking-tight text-accent">
                <img src="/icon.svg" alt="" width={80} height={80} className="size-20" />
                <span className="text-2xl tracking-tight">{P.home.brand}</span>
              </p>
              <h1 className="max-w-2xl text-xl font-semibold tracking-tight text-ink sm:text-2xl">
                {P.home.headline}
              </h1>
              <p className="max-w-xl text-base text-muted">{P.home.subhead}</p>
            </div>

            <form
              onSubmit={submit}
              role="search"
              className="public-fade-up public-fade-up-delay flex w-full flex-col rounded-lg border border-line bg-surface p-2 shadow-overlay transition-shadow focus-within:border-accent focus-within:shadow-overlay sm:flex-row sm:items-center"
            >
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
              <div aria-hidden className="mx-3 h-px bg-line sm:mx-0 sm:hidden" />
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
              <PrimaryButton type="submit" className="w-full shrink-0 sm:w-auto sm:min-w-36">
                {P.directory.search}
              </PrimaryButton>
            </form>

            <div className="public-fade-up public-fade-up-delay-2 flex w-full flex-col items-center gap-5">
              {cities?.kind === 'ok' && cities.names.length > 0 ? (
                <ul className="flex flex-wrap justify-center gap-2" aria-label={P.home.cities}>
                  {cities.names.map((name) => (
                    <li key={name}>
                      <button
                        type="button"
                        onClick={() => go(name, specialty)}
                        className="inline-flex min-h-11 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium text-ink transition-colors hover:border-accent hover:text-accent"
                      >
                        {name}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {cities?.kind === 'ok' && cities.names.length === 0 ? (
                <div className="flex w-full max-w-xl flex-col items-center gap-4 rounded-lg border border-line bg-surface px-5 py-6 text-center shadow-overlay">
                  <h2 className="text-base font-semibold text-ink">{P.home.emptyCitiesTitle}</h2>
                  <p className="text-sm text-muted">{P.home.emptyCitiesBody}</p>
                  <div className="flex flex-wrap justify-center gap-3">
                    <ButtonLink tone="primary" href={accountPath()}>
                      {P.home.emptyCitiesAccount}
                    </ButtonLink>
                    <ButtonLink tone="secondary" href={PROFESSIONALS_PATH}>
                      {P.home.emptyCitiesPro}
                    </ButtonLink>
                  </div>
                </div>
              ) : null}
              {cities?.kind === 'offline' ? (
                <div
                  role="alert"
                  className="flex w-full max-w-xl flex-col items-center gap-4 rounded-lg border border-line bg-surface px-5 py-6 text-center shadow-overlay"
                >
                  <h2 className="text-base font-semibold text-ink">{P.home.offlineCitiesTitle}</h2>
                  <p className="text-sm text-ink">{P.home.offlineCitiesBody}</p>
                </div>
              ) : null}
              <ul className="flex flex-wrap justify-center gap-2" aria-label={P.home.specialtyShortcuts}>
                {SHORTCUTS.map((code) => (
                  <li key={code}>
                    <a
                      href={directorySearchPath({ specialty: code })}
                      className="inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium text-accent no-underline transition-colors hover:bg-surface"
                    >
                      {specialtyLabel(code)}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section
          className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-12"
          aria-labelledby="home-promises"
        >
          <h2 id="home-promises" className="text-lg font-semibold tracking-tight text-ink">
            {P.home.promises}
          </h2>
          <ul className="grid gap-3 sm:grid-cols-3">
            {[P.home.promiseBook, P.home.promiseRemind, P.home.promiseAccount].map((text) => (
              <li
                key={text}
                className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4"
              >
                <span className="size-2 rounded-full bg-accent" aria-hidden />
                <p className="text-sm font-medium text-ink">{text}</p>
              </li>
            ))}
          </ul>
          <PrivacyFooter controller={null} />
        </section>
      </main>
    </PublicChrome>
  )
}
