import { Mail, MessageCircle, Phone } from 'lucide-react'
import { readSupportContact, whatsappHref, type SupportContact } from '@kenelafia/i18n/appConfig'
import { S } from '@/i18n'
import { sessionCan, type Session } from '@/auth/session'

/** Re-export for tests that import the helper from this module. */
export { whatsappHref }

export type GuideId = keyof typeof S.helpCentre.guides

/**
 * The guides a person's post calls for, most specific first. A facility administrator sets the
 * clinic up; whoever writes care reads the visit guide and the named sharing journey; the desk,
 * the till and the pharmacy read theirs. "Without internet" concerns everyone and closes the list.
 */
export function guidesFor(session: Session): GuideId[] {
  const mine: GuideId[] = []
  if (sessionCan(session, 'settings:write')) mine.push('start')
  if (sessionCan(session, 'clinical:write')) {
    mine.push('clinician')
    mine.push('share')
  }
  if (sessionCan(session, 'appointment:write') && !sessionCan(session, 'clinical:write')) {
    mine.push('desk')
  }
  if (sessionCan(session, 'billing:manage') && !sessionCan(session, 'clinical:write')) {
    mine.push('cash')
  }
  if (sessionCan(session, 'pharmacy:write') && !sessionCan(session, 'clinical:write')) {
    mine.push('pharmacy')
  }
  mine.push('offline')
  return mine
}

const ALL_GUIDES: readonly GuideId[] = [
  'start',
  'desk',
  'clinician',
  'share',
  'cash',
  'pharmacy',
  'offline',
]

/**
 * The Help screen (`#/help`): the guides for this person's post open, the others folded under them,
 * the frequent questions, and how to reach the operator's support — what a new member of staff
 * needs without a trainer in the room.
 */
export function HelpScreen({ session }: { session: Session }) {
  const mine = guidesFor(session)
  const others = ALL_GUIDES.filter((g) => !mine.includes(g))
  const support = readSupportContact()
  return (
    <div className="flex max-w-3xl flex-col gap-10 pb-16">
      <header>
        <h1 className="text-xl font-semibold text-ink">{S.helpCentre.title}</h1>
        <p className="mt-1 text-sm text-muted">{S.helpCentre.intro}</p>
      </header>

      <section aria-labelledby="help-mine" className="flex flex-col gap-6">
        <h2 id="help-mine" className="text-lg font-semibold text-ink">
          {S.helpCentre.forYou}
        </h2>
        {mine.map((id) => (
          <Guide key={id} id={id} open />
        ))}
      </section>

      {others.length > 0 ? (
        <section aria-labelledby="help-others" className="flex flex-col gap-2">
          <h2 id="help-others" className="text-lg font-semibold text-ink">
            {S.helpCentre.others}
          </h2>
          {others.map((id) => (
            <Guide key={id} id={id} open={false} />
          ))}
        </section>
      ) : null}

      <section aria-labelledby="help-faq" className="flex flex-col gap-4">
        <h2 id="help-faq" className="text-lg font-semibold text-ink">
          {S.helpCentre.faqTitle}
        </h2>
        <dl className="flex flex-col gap-4">
          {S.helpCentre.faq.map((item) => (
            <div key={item.q}>
              <dt className="text-base font-semibold text-ink">{item.q}</dt>
              <dd className="mt-1 text-base text-ink">{item.a}</dd>
            </div>
          ))}
        </dl>
      </section>

      <SupportSection support={support} />
    </div>
  )
}

function Guide({ id, open }: { id: GuideId; open: boolean }) {
  const guide = S.helpCentre.guides[id]
  if (open) {
    return (
      <div>
        <h3 className="text-base font-semibold text-ink">{guide.title}</h3>
        <Steps steps={guide.steps} />
      </div>
    )
  }
  return (
    <details className="group border-b border-line py-2">
      <summary className="cursor-pointer py-1 text-base font-semibold text-ink">{guide.title}</summary>
      <Steps steps={guide.steps} />
    </details>
  )
}

function Steps({ steps }: { steps: readonly string[] }) {
  return (
    <ol className="mt-2 flex list-decimal flex-col gap-2 pl-6 text-base text-ink">
      {steps.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ol>
  )
}

function SupportSection({ support }: { support: SupportContact }) {
  const whatsapp = whatsappHref(support.whatsapp)
  const any = support.phone || support.email || whatsapp
  return (
    <section aria-labelledby="help-support" className="flex flex-col gap-3">
      <h2 id="help-support" className="text-lg font-semibold text-ink">
        {S.helpCentre.supportTitle}
      </h2>
      {any ? (
        <>
          <p className="text-base text-ink">{S.helpCentre.supportIntro}</p>
          <ul className="flex flex-col gap-2 text-base">
            {support.phone ? (
              <li className="flex items-center gap-2">
                <Phone size={18} aria-hidden className="text-muted" />
                <span className="text-muted">{S.helpCentre.supportPhone}</span>
                <a href={`tel:${support.phone.replace(/\s/g, '')}`} className="text-accent">
                  {support.phone}
                </a>
              </li>
            ) : null}
            {whatsapp ? (
              <li className="flex items-center gap-2">
                <MessageCircle size={18} aria-hidden className="text-muted" />
                <span className="text-muted">{S.helpCentre.supportWhatsapp}</span>
                <a href={whatsapp} target="_blank" rel="noreferrer" className="text-accent">
                  {support.whatsapp}
                </a>
              </li>
            ) : null}
            {support.email ? (
              <li className="flex items-center gap-2">
                <Mail size={18} aria-hidden className="text-muted" />
                <span className="text-muted">{S.helpCentre.supportEmail}</span>
                <a href={`mailto:${support.email}`} className="text-accent">
                  {support.email}
                </a>
              </li>
            ) : null}
          </ul>
          {support.hours ? (
            <p className="text-sm text-muted">
              {S.helpCentre.supportHours} : {support.hours}
            </p>
          ) : null}
        </>
      ) : (
        <p className="text-base text-muted">{S.helpCentre.supportNone}</p>
      )}
    </section>
  )
}
