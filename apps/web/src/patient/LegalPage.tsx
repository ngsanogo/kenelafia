import { useEffect } from 'react'
import { readOperatorLegal, readSupportContact } from '@kenelafia/i18n/appConfig'
import { legalDocFromPath, legalPath, type LegalDoc } from '@/legal/paths'
import { PublicChrome } from './PublicChrome'
import { PrivacyFooter } from './PrivacyFooter'
import { P } from './strings'

const DOCS: readonly LegalDoc[] = ['mentions', 'confidentialite', 'cookies', 'cgu']

/**
 * Empty operator fields are omitted. Go-live counsel steps live in
 * `docs/compliance/pre-production-gates.md`, never on the public page.
 */
export function LegalPage({ pathname }: { pathname: string }) {
  const doc = legalDocFromPath(pathname)

  useEffect(() => {
    document.title = pageTitle(doc)
  }, [doc])

  return (
    <PublicChrome bare>
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-4 py-8">
        <p>
          <a
            href={doc === 'index' || doc === null ? '/' : legalPath()}
            className="text-sm font-medium text-ink no-underline underline-offset-2 hover:underline"
          >
            ‹ {doc === 'index' || doc === null ? P.legal.backHome : P.legal.backIndex}
          </a>
        </p>
        {doc === null ? <UnknownDoc /> : doc === 'index' ? <LegalIndex /> : <LegalDocument doc={doc} />}
        <PrivacyFooter controller={null} />
      </main>
    </PublicChrome>
  )
}

function pageTitle(doc: LegalDoc | 'index' | null): string {
  if (doc === null) return P.legal.unknownTitle
  if (doc === 'index') return P.legal.index.pageTitle
  return P.legal[doc].pageTitle
}

function UnknownDoc() {
  return (
    <article className="flex flex-col gap-3">
      <h1 className="text-xl font-semibold tracking-tight text-ink">{P.legal.unknownTitle}</h1>
      <p className="text-base text-muted">{P.legal.unknownBody}</p>
      <a href={legalPath()} className="text-sm font-medium text-accent no-underline hover:underline">
        {P.legal.backIndex}
      </a>
    </article>
  )
}

function LegalIndex() {
  return (
    <article className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold tracking-tight text-ink sm:text-2xl">
          {P.legal.index.title}
        </h1>
        <p className="text-base text-muted">{P.legal.index.intro}</p>
      </header>
      <nav aria-label={P.legal.navLabel}>
        <ul className="flex flex-col gap-3">
          {DOCS.map((slug) => (
            <li key={slug}>
              <a
                href={legalPath(slug)}
                className="text-base font-medium text-accent no-underline underline-offset-2 hover:underline"
              >
                {P.legal.links[slug]}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </article>
  )
}

function LegalDocument({ doc }: { doc: LegalDoc }) {
  return (
    <article className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold tracking-tight text-ink sm:text-2xl">
          {P.legal[doc].title}
        </h1>
      </header>
      {doc === 'mentions' ? <MentionsBody /> : null}
      {doc === 'confidentialite' ? <PrivacyBody /> : null}
      {doc === 'cookies' ? <CookiesBody /> : null}
      {doc === 'cgu' ? <TermsBody /> : null}
    </article>
  )
}

/** Omit the line when the deployment left the value empty. */
function Field({ label, value }: { label: string; value: string }) {
  if (value.trim() === '') return null
  return (
    <p>
      <span className="font-medium text-ink">{label} : </span>
      <span className="text-ink">{value}</span>
    </p>
  )
}

function MentionsBody() {
  const identity = readOperatorLegal()
  const support = readSupportContact()
  const m = P.legal.mentions
  return (
    <div className="flex flex-col gap-6 text-base text-ink">
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{m.publisherHeading}</h2>
        <p className="text-muted">{m.publisherIntro}</p>
        <Field label={m.nameLabel} value={identity.publisherName} />
        <Field label={m.addressLabel} value={identity.publisherAddress} />
        <Field label={m.contactLabel} value={identity.publisherContact} />
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{m.hostingHeading}</h2>
        <p className="text-muted">{m.hostingIntro}</p>
        <Field label={m.hostingLabel} value={identity.hostingProvider} />
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{m.dpoHeading}</h2>
        <p className="text-muted">{m.dpoIntro}</p>
        <Field label={m.dpoLabel} value={identity.dpoContact} />
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{m.supportHeading}</h2>
        <p className="text-muted">{m.supportIntro}</p>
        <Field label={m.supportPhoneLabel} value={support.phone} />
        <Field label={m.supportEmailLabel} value={support.email} />
        <Field label={m.supportWhatsappLabel} value={support.whatsapp} />
        <Field label={m.supportHoursLabel} value={support.hours} />
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{m.facilityHeading}</h2>
        <p className="text-muted">{m.facilityBody}</p>
      </section>
      <Section title={m.trademarksHeading} body={m.trademarksBody} />
    </div>
  )
}

function PrivacyBody() {
  const c = P.legal.confidentialite
  return (
    <div className="flex flex-col gap-6 text-base text-ink">
      <p className="text-muted">{c.p1}</p>
      <Section title={c.controllersHeading} body={c.controllersBody} />
      <Section title={c.purposesHeading} body={c.purposesBody} />
      <Section title={c.dataHeading} body={c.dataBody} />
      <Section title={c.rightsHeading} body={c.rightsBody} />
      <Section title={c.securityHeading} body={c.securityBody} />
      <Section title={c.contactHeading} body={c.contactBody} />
    </div>
  )
}

function CookiesBody() {
  const c = P.legal.cookies
  return (
    <div className="flex flex-col gap-6 text-base text-ink">
      <p className="text-muted">{c.p1}</p>
      <Section title={c.necessaryHeading} body={c.necessaryBody} />
      <Section title={c.thirdPartyHeading} body={c.thirdPartyBody} />
      <Section title={c.changeHeading} body={c.changeBody} />
    </div>
  )
}

function TermsBody() {
  const c = P.legal.cgu
  return (
    <div className="flex flex-col gap-6 text-base text-ink">
      <p className="text-muted">{c.p1}</p>
      <Section title={c.serviceHeading} body={c.serviceBody} />
      <Section title={c.accountsHeading} body={c.accountsBody} />
      <Section title={c.healthHeading} body={c.healthBody} />
      <Section title={c.forbiddenHeading} body={c.forbiddenBody} />
      <Section title={c.liabilityHeading} body={c.liabilityBody} />
      <Section title={c.contactHeading} body={c.contactBody} />
    </div>
  )
}

function Section({ title, body }: { title: string; body: string }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="text-muted">{body}</p>
    </section>
  )
}
