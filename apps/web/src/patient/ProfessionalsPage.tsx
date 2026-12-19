import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  formatMoney,
  LEAD_HONEYPOT_FIELD,
  parseLeadRequest,
  type PublicPlan,
} from '@kenelafia/api-contract'
import { readSupportContact, whatsappHref } from '@kenelafia/i18n/appConfig'
import type { CommercialApi } from './api'
import { BookingApiError } from './api'
import { errorText } from './errors'
import { PrivacyFooter } from './PrivacyFooter'
import { PublicChrome } from './PublicChrome'
import { clinicalAppHref } from './route'
import { P, fmt, getIntlLocaleTag } from './strings'
import { ButtonLink, Notice, PrimaryButton, QuietButton, TextInput } from './ui'

interface DemoForm {
  facilityName: string
  contactName: string
  phone: string
  email: string
  city: string
  country: string
  practitionerCount: string
  planId: string
  message: string
  /** Honeypot: off screen, out of tab order; humans leave it empty. */
  website: string
}

const EMPTY_FORM: DemoForm = {
  facilityName: '',
  contactName: '',
  phone: '',
  email: '',
  city: '',
  country: '',
  practitionerCount: '',
  planId: '',
  message: '',
  website: '',
}

type InvalidField = keyof typeof P.pro.invalid

const FIELD_CLASS =
  'min-h-12 rounded-md border border-edge bg-surface px-3 text-base text-ink aria-invalid:border-alert'

export function ProfessionalsPage({ api }: { api: CommercialApi }) {
  // undefined = loading; ok = published list (possibly empty); offline = request failed.
  const [plans, setPlans] = useState<
    { kind: 'ok'; list: PublicPlan[] } | { kind: 'offline' } | undefined
  >(undefined)
  const [form, setForm] = useState<DemoForm>(EMPTY_FORM)
  const [invalid, setInvalid] = useState<InvalidField | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const [refusals, setRefusals] = useState(0)

  useEffect(() => {
    document.title = P.pro.title
    let live = true
    api
      .plans()
      .then((list) => {
        if (live) setPlans({ kind: 'ok', list })
      })
      .catch(() => {
        if (live) setPlans({ kind: 'offline' })
      })
    return () => {
      live = false
    }
  }, [api])

  useEffect(() => {
    if (refusals > 0) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [refusals])

  const set = (field: keyof DemoForm) => (value: string) => {
    setForm((f) => ({ ...f, [field]: value }))
    setInvalid((refused) => (refused === field ? null : refused))
  }

  function choosePlan(planId: string) {
    set('planId')(planId)
    document.getElementById('demo')?.scrollIntoView?.({ block: 'start' })
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setInvalid(null)
    const count = form.practitionerCount.trim()
    const request = {
      facilityName: form.facilityName,
      contactName: form.contactName,
      phone: form.phone,
      email: form.email,
      city: form.city,
      country: form.country,
      practitionerCount: count === '' ? null : Number(count),
      planId: form.planId === '' ? null : form.planId,
      message: form.message,
    }
    // Same rule as the server, client-side first so the visitor sees which field to fix.
    const parsed = parseLeadRequest(request)
    if (!parsed.ok) {
      const field = parsed.errors[0]?.field ?? ''
      if (field in P.pro.invalid) {
        setInvalid(field as InvalidField)
        setRefusals((n) => n + 1)
        return
      }
      setError(P.errors.failed)
      return
    }
    if (parsed.trap) return
    setSending(true)
    try {
      await api.requestDemo({ ...parsed.value, [LEAD_HONEYPOT_FIELD]: form.website })
      setSentTo(parsed.value.phone)
      setForm(EMPTY_FORM)
    } catch (err) {
      setError(errorText(err instanceof BookingApiError ? err.code : 'failed'))
    } finally {
      setSending(false)
    }
  }

  return (
    <PublicChrome bare>
      <main className="flex flex-1 flex-col">
        <section className="public-hero relative overflow-hidden bg-fill">
          <div className="public-hero-glow" aria-hidden />
          <div className="relative mx-auto grid w-full max-w-5xl gap-10 px-4 py-14 sm:py-20 lg:grid-cols-2 lg:items-center lg:gap-14">
            <div className="public-fade-up flex flex-col gap-6">
              <p className="text-sm font-medium text-accent">{P.pro.eyebrow}</p>
              <h1 className="text-2xl font-semibold tracking-tight text-ink">{P.pro.headline}</h1>
              <p className="max-w-xl text-base text-ink">{P.pro.subhead}</p>
              <div className="flex flex-wrap gap-3">
                <ButtonLink tone="primary" href="#demo">
                  {P.pro.askDemo}
                </ButtonLink>
                <ButtonLink tone="outline" href={clinicalAppHref()}>
                  {P.pro.signIn}
                </ButtonLink>
              </div>
            </div>
            <div
              className="public-fade-up public-fade-up-delay pro-preview-frame hidden sm:block"
              role="img"
              aria-label={P.pro.previewAria}
            >
              <div className="flex items-center gap-2 border-b border-line bg-page px-4 py-3">
                <img src="/favicon.svg" alt="" width={20} height={20} className="size-5" />
                <span className="text-sm font-semibold text-ink">{P.home.brand}</span>
              </div>
              <div className="grid grid-cols-[7rem_1fr] gap-0">
                <aside className="flex flex-col gap-2 border-r border-line bg-page px-3 py-4 text-xs text-muted">
                  <span className="rounded-md bg-fill-strong px-2 py-1 font-medium text-ink">
                    {P.pro.previewToday}
                  </span>
                  <span className="px-2 py-1">{P.pro.previewWaiting}</span>
                  <span className="px-2 py-1">{P.pro.previewVisit}</span>
                </aside>
                <div className="flex flex-col gap-3 bg-surface p-4">
                  <p className="text-sm font-semibold text-ink">{P.pro.previewToday}</p>
                  <div className="rounded-md border border-line bg-fill px-3 py-3">
                    <p className="text-sm font-medium text-ink">{P.pro.previewPatient}</p>
                    <p className="text-xs text-muted">{P.pro.previewSlot}</p>
                  </div>
                  <div className="h-16 rounded-md border border-dashed border-line bg-page" />
                </div>
              </div>
            </div>
          </div>
        </section>

        <div className="mx-auto flex w-full max-w-5xl flex-col gap-14 px-4 py-12">
          <Section id="audience" title={P.pro.forWhoTitle}>
            <Cards items={P.pro.forWho} columns="sm:grid-cols-3" />
          </Section>

          <Section id="desks" title={P.pro.postsTitle}>
            <Cards items={P.pro.posts} columns="sm:grid-cols-2 lg:grid-cols-3" />
          </Section>

          <Section id="fit" title={P.pro.whyTitle}>
            <Cards items={P.pro.why} columns="sm:grid-cols-2" />
          </Section>

          <Section id="offers" title={P.pro.plansTitle}>
            {plans === undefined ? (
              <p role="status" className="text-base text-muted">
                {P.pro.plansLoading}
              </p>
            ) : plans.kind === 'offline' ? (
              <div
                role="alert"
                className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-6"
              >
                <h3 className="text-lg font-semibold text-ink">{P.pro.plansOfflineTitle}</h3>
                <p className="text-base text-ink">{P.pro.plansOfflineBody}</p>
              </div>
            ) : plans.list.length === 0 ? (
              <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-6">
                <h3 className="text-lg font-semibold text-ink">{P.pro.onQuote}</h3>
                <p className="text-base text-muted">{P.pro.onQuoteBody}</p>
              </div>
            ) : (
              <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {plans.list.map((plan) => (
                  <PlanCard key={plan.id} plan={plan} onChoose={() => choosePlan(plan.id)} />
                ))}
              </ul>
            )}
          </Section>

          <Section id="faq" title={P.pro.faqTitle}>
            <div className="flex flex-col divide-y divide-line border-y border-line">
              {P.pro.faq.map((item) => (
                <details key={item.q} className="group py-3">
                  <summary className="flex min-h-11 cursor-pointer items-center text-base font-medium text-ink">
                    {item.q}
                  </summary>
                  <p className="pt-1 pb-2 text-base text-muted">{item.a}</p>
                </details>
              ))}
            </div>
          </Section>

          <Section id="demo" title={P.pro.formTitle}>
            {sentTo ? (
              <div role="status" className="flex flex-col items-start gap-3 rounded-lg bg-fill p-6">
                <h3 className="text-lg font-semibold text-ink">{P.pro.sentTitle}</h3>
                <p className="text-base text-ink">{fmt(P.pro.sentBody, { phone: sentTo })}</p>
                <QuietButton onClick={() => setSentTo(null)}>{P.pro.sendAnother}</QuietButton>
              </div>
            ) : (
              <form
                ref={formRef}
                onSubmit={(e) => void submit(e)}
                noValidate
                className="flex max-w-2xl flex-col gap-4"
              >
                <p className="text-base text-muted">{P.pro.formIntro}</p>
                <TextInput
                  label={P.pro.facilityName}
                  required
                  maxLength={120}
                  autoComplete="organization"
                  value={form.facilityName}
                  onChange={(e) => set('facilityName')(e.target.value)}
                  error={invalid === 'facilityName' ? P.pro.invalid.facilityName : undefined}
                />
                <TextInput
                  label={P.pro.contactName}
                  required
                  maxLength={120}
                  autoComplete="name"
                  value={form.contactName}
                  onChange={(e) => set('contactName')(e.target.value)}
                  error={invalid === 'contactName' ? P.pro.invalid.contactName : undefined}
                />
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextInput
                    label={P.pro.phone}
                    required
                    type="tel"
                    inputMode="tel"
                    maxLength={20}
                    autoComplete="tel"
                    value={form.phone}
                    onChange={(e) => set('phone')(e.target.value)}
                    error={invalid === 'phone' ? P.pro.invalid.phone : undefined}
                  />
                  <TextInput
                    label={P.pro.email}
                    type="email"
                    inputMode="email"
                    maxLength={254}
                    autoComplete="email"
                    value={form.email}
                    onChange={(e) => set('email')(e.target.value)}
                    error={invalid === 'email' ? P.pro.invalid.email : undefined}
                  />
                  <TextInput
                    label={P.pro.city}
                    required
                    maxLength={80}
                    autoComplete="address-level2"
                    value={form.city}
                    onChange={(e) => set('city')(e.target.value)}
                    error={invalid === 'city' ? P.pro.invalid.city : undefined}
                  />
                  <TextInput
                    label={P.pro.country}
                    maxLength={80}
                    autoComplete="country-name"
                    value={form.country}
                    onChange={(e) => set('country')(e.target.value)}
                  />
                  <TextInput
                    label={P.pro.practitionerCount}
                    inputMode="numeric"
                    maxLength={5}
                    value={form.practitionerCount}
                    onChange={(e) => set('practitionerCount')(e.target.value.replace(/\D/g, ''))}
                    error={invalid === 'practitionerCount' ? P.pro.invalid.practitionerCount : undefined}
                  />
                  <label className="flex flex-col gap-1">
                    <span className="text-sm font-medium text-ink">{P.pro.plan}</span>
                    <select
                      className={FIELD_CLASS}
                      value={form.planId}
                      onChange={(e) => set('planId')(e.target.value)}
                    >
                      <option value="">{P.pro.planNone}</option>
                      {(plans?.kind === 'ok' ? plans.list : []).map((plan) => (
                        <option key={plan.id} value={plan.id}>
                          {plan.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="demo-message" className="text-sm font-medium text-ink">
                    {P.pro.message}
                  </label>
                  <textarea
                    id="demo-message"
                    className={`${FIELD_CLASS} min-h-28 py-2`}
                    maxLength={1000}
                    aria-describedby="demo-message-hint"
                    value={form.message}
                    onChange={(e) => set('message')(e.target.value)}
                  />
                  <p id="demo-message-hint" className="text-sm text-muted">
                    {P.pro.messageHint}
                  </p>
                </div>
                <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
                  <label>
                    {P.pro.trap}
                    <input
                      tabIndex={-1}
                      autoComplete="off"
                      name={LEAD_HONEYPOT_FIELD}
                      value={form.website}
                      onChange={(e) => set('website')(e.target.value)}
                    />
                  </label>
                </div>
                {error ? <Notice tone="error">{error}</Notice> : null}
                <PrimaryButton type="submit" disabled={sending} className="self-start">
                  {sending ? P.pro.sending : P.pro.submit}
                </PrimaryButton>
              </form>
            )}
          </Section>

          <SupportBlock />
          <PrivacyFooter controller={null} />
        </div>
      </main>
    </PublicChrome>
  )
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="flex flex-col gap-5">
      <h2 id={`${id}-title`} className="text-xl font-semibold tracking-tight text-ink">
        {title}
      </h2>
      {children}
    </section>
  )
}

function Cards({
  items,
  columns,
}: {
  items: readonly { title: string; body: string }[]
  columns: string
}) {
  return (
    <ul className={`grid gap-4 ${columns}`}>
      {items.map((item) => (
        <li
          key={item.title}
          className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-5 transition-colors hover:border-edge hover:bg-fill"
        >
          <span
            aria-hidden
            className="flex size-8 items-center justify-center rounded-md bg-fill-strong text-sm font-semibold text-accent"
          >
            {item.title.slice(0, 1)}
          </span>
          <div className="flex flex-col gap-1">
            <h3 className="text-base font-semibold text-ink">{item.title}</h3>
            <p className="text-base text-muted">{item.body}</p>
          </div>
        </li>
      ))}
    </ul>
  )
}

function PlanCard({ plan, onChoose }: { plan: PublicPlan; onChoose: () => void }) {
  const price = (amount: number) => formatMoney(amount, plan.currency, getIntlLocaleTag())
  return (
    <li
      className={`flex flex-col gap-3 rounded-lg border bg-surface p-6 ${plan.highlighted ? 'border-accent' : 'border-line'}`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-lg font-semibold text-ink">{plan.name}</h3>
        {plan.highlighted ? (
          <span className="rounded-sm bg-accent px-2 py-1 text-xs font-medium text-on-accent">
            {P.pro.highlighted}
          </span>
        ) : null}
      </div>
      {plan.tagline ? <p className="text-base text-muted">{plan.tagline}</p> : null}
      <p className="text-xl font-semibold text-ink tabular-nums">
        {fmt(P.pro.perMonth, { price: price(plan.monthlyPrice) })}
      </p>
      {plan.yearlyPrice !== null ? (
        <p className="text-sm text-muted tabular-nums">
          {fmt(P.pro.perYear, { price: price(plan.yearlyPrice) })}
        </p>
      ) : null}
      <ul className="flex flex-col gap-1 text-base text-ink">
        <li>
          {plan.maxPractitioners === null
            ? P.pro.practitionersUnlimited
            : plan.maxPractitioners === 1
              ? P.pro.practitionersOne
              : fmt(P.pro.practitioners, { count: String(plan.maxPractitioners) })}
        </li>
        <li>{fmt(P.pro.smsIncluded, { count: String(plan.smsPerMonth) })}</li>
        {plan.modules.length > 0 ? (
          <li>
            {fmt(P.pro.modulesIncluded, {
              modules: plan.modules
                .map((id) => P.pro.module[id as keyof typeof P.pro.module] ?? id)
                .join(', '),
            })}
          </li>
        ) : null}
      </ul>
      <QuietButton className="mt-auto self-start" onClick={onChoose}>
        {P.pro.choosePlan}
      </QuietButton>
    </li>
  )
}

/** From deployment support config; omit the whole block when none is set. */
function SupportBlock() {
  const support = readSupportContact()
  const lines = [
    support.phone
      ? {
          label: P.pro.supportPhone,
          value: support.phone,
          href: `tel:${support.phone.replace(/\s/g, '')}`,
        }
      : null,
    support.whatsapp
      ? {
          label: P.pro.supportWhatsapp,
          value: support.whatsapp,
          href: whatsappHref(support.whatsapp),
        }
      : null,
    support.email
      ? { label: P.pro.supportEmail, value: support.email, href: `mailto:${support.email}` }
      : null,
    support.hours ? { label: P.pro.supportHours, value: support.hours, href: null } : null,
  ].filter((line) => line !== null)
  if (lines.length === 0) return null
  return (
    <section aria-labelledby="support-title" className="flex flex-col gap-3">
      <h2 id="support-title" className="text-xl font-semibold tracking-tight text-ink">
        {P.pro.supportTitle}
      </h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-base">
        {lines.map((line) => (
          <div key={line.label} className="contents">
            <dt className="text-muted">{line.label}</dt>
            <dd>
              {line.href ? (
                <a href={line.href} className="text-accent">
                  {line.value}
                </a>
              ) : (
                line.value
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
