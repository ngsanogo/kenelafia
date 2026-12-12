import { useState, type FormEvent } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { CreateSiteResponse, ModuleId, PlatformPlan, SalesLead } from '@kenelafia/api-contract'
import {
  CONSULTATION_PRACTICE_FLAGS,
  DEFAULT_CURRENCY,
  CREATE_SITE_SMS_CREDIT_MAX,
  moduleDependencyField,
  sanitizeUsername,
  SELLABLE_MODULE_IDS,
  usernameProblem,
} from '@kenelafia/api-contract'
import { Alert, Button, Field, NativeSelect, SectionHeading } from '@/ui/common/primitives'
import { TimeZoneSelect, deviceTimeZone } from '@/ui/common/TimeZoneSelect'
import { S, fmt } from '@/i18n'
import { PlatformHttpError, createPlatformSite } from '@/api/platform'
import { passwordProblem } from '@/auth/passwordPolicy'
import { addCalendarDays, todayLocalIso } from '@/core/clock'
import { DateInput } from '@/ui/settings/DateInput'
import { ConsolePage } from './ConsolePage'
import { EntitlementChecks } from './siteEntitlements'
import { CurrencySelect } from './CurrencySelect'

/** Create a site (optionally prefilled from a lead; server converts the lead in the same act). */
export function CreateSiteForm({
  lead,
  plans,
  onCancel,
  onCreated,
}: {
  lead: SalesLead | null
  plans: readonly PlatformPlan[]
  onCancel: () => void
  onCreated: (res: CreateSiteResponse) => void
}) {
  const [name, setName] = useState(lead?.facilityName ?? '')
  const [codePrefix, setCodePrefix] = useState('')
  // Default device zone; keep the control visible so the operator can change it.
  const [timeZone, setTimeZone] = useState(deviceTimeZone)
  const [currency, setCurrency] = useState(DEFAULT_CURRENCY)
  const [adminName, setAdminName] = useState(lead?.contactName ?? '')
  const [adminUsername, setAdminUsername] = useState('')
  const [adminPassword, setAdminPassword] = useState('')
  const [adminPasswordConfirm, setAdminPasswordConfirm] = useState('')
  const [entitlements, setEntitlements] = useState(
    () => new Set(SELLABLE_MODULE_IDS.filter((id) => CONSULTATION_PRACTICE_FLAGS[id] === true)),
  )
  const [planId, setPlanId] = useState(lead?.planId ?? '')
  const [trialEndsOn, setTrialEndsOn] = useState(() => addCalendarDays(todayLocalIso(), 30))
  const [paidUntil, setPaidUntil] = useState('')
  const [smsCredit, setSmsCredit] = useState(() => {
    const plan = plans.find((p) => p.id === (lead?.planId ?? ''))
    return plan ? String(plan.smsPerMonth) : '0'
  })
  const [billingName, setBillingName] = useState(lead?.contactName ?? '')
  const [billingPhone, setBillingPhone] = useState(lead?.phone ?? '')
  const [billingEmail, setBillingEmail] = useState(lead?.email ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const activePlans = plans.filter((p) => p.active || p.id === planId)

  function choosePlan(id: string) {
    setPlanId(id)
    const plan = plans.find((p) => p.id === id)
    if (plan && (smsCredit === '' || smsCredit === '0')) setSmsCredit(String(plan.smsPerMonth))
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!name.trim()) return setError(S.platform.create.errName)
    if (!/^[A-Za-z]{2,5}$/.test(codePrefix)) return setError(S.platform.create.errPrefix)
    if (!adminName.trim()) return setError(S.platform.create.errAdminName)
    const userIssue = usernameProblem(adminUsername)
    if (userIssue) return setError(S.platform.create.errAdminUsername)
    const pwIssue = passwordProblem(adminPassword)
    if (pwIssue) return setError(S.platform.create.errAdminPassword)
    if (adminPassword !== adminPasswordConfirm) return setError(S.platform.create.errPasswordMismatch)
    const credit = smsCredit.trim() === '' ? 0 : Number(smsCredit)
    if (!Number.isInteger(credit) || credit < 0 || credit > CREATE_SITE_SMS_CREDIT_MAX) {
      return setError(S.platform.create.errSmsCredit)
    }

    const moduleFlags: Partial<Record<ModuleId, boolean>> = {}
    for (const id of entitlements) moduleFlags[id] = true
    if (moduleDependencyField(moduleFlags)) return setError(S.platform.console.entitlementsDependency)

    const hasContract =
      planId !== '' ||
      trialEndsOn !== '' ||
      paidUntil !== '' ||
      billingName.trim() !== '' ||
      billingPhone.trim() !== '' ||
      billingEmail.trim() !== ''

    setBusy(true)
    try {
      const res = await createPlatformSite({
        name: name.trim(),
        codePrefix: codePrefix.toUpperCase(),
        bootstrapAdmin: {
          name: adminName.trim(),
          username: sanitizeUsername(adminUsername),
          password: adminPassword,
          role: 'ItAdmin',
        },
        timeZone,
        currency,
        moduleFlags,
        ...(lead ? { leadId: lead.id } : {}),
        ...(hasContract
          ? {
              subscription: {
                planId: planId || null,
                trialEndsOn: trialEndsOn || null,
                paidUntil: paidUntil || null,
                billingContact: {
                  name: billingName.trim(),
                  phone: billingPhone.trim(),
                  email: billingEmail.trim(),
                },
              },
            }
          : {}),
        ...(credit > 0 ? { smsCredit: credit } : {}),
      })
      onCreated(res)
    } catch (err) {
      const code = err instanceof PlatformHttpError ? err.code : 'request_failed'
      const known: Record<string, string> = S.platform.create.errors
      setError(known[code] ?? S.platform.create.errGeneric)
      setBusy(false)
    }
  }

  return (
    <ConsolePage narrow>
      <header>
        <h1 className="text-xl font-semibold">{S.platform.create.title}</h1>
        <p className="mt-1 text-muted">
          {lead
            ? fmt(S.platform.create.fromLead, { contact: lead.contactName, facility: lead.facilityName })
            : S.platform.create.subtitle}
        </p>
      </header>
      {/* `aria` validation: submit names missing fields; avoid :invalid on untouched empties. */}
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-8">
        <div className="flex flex-col gap-4">
          <Field
            label={S.platform.create.siteName}
            value={name}
            onChange={setName}
            isRequired
            validationBehavior="aria"
            autoFocus
          />
          <Field
            label={S.platform.create.codePrefix}
            value={codePrefix}
            onChange={(v) =>
              setCodePrefix(
                v
                  .toUpperCase()
                  .replace(/[^A-Z]/g, '')
                  .slice(0, 5),
              )
            }
            isRequired
            validationBehavior="aria"
          />
          <TimeZoneSelect
            label={S.platform.create.timeZone}
            description={S.platform.create.timeZoneHint}
            value={timeZone}
            onChange={setTimeZone}
            isRequired
          />
          <CurrencySelect
            label={S.platform.create.currency}
            description={S.platform.create.currencyHint}
            value={currency}
            onChange={setCurrency}
          />
          <p className="text-muted">{S.settings.productBody}</p>
        </div>
        <section className="flex flex-col gap-4">
          <SectionHeading
            title={S.platform.create.pilotSection}
            description={S.platform.create.pilotHint}
          />
          <NativeSelect
            label={S.platform.create.plan}
            value={planId}
            onChange={(e) => choosePlan(e.target.value)}
          >
            <option value="">{S.platform.create.noPlan}</option>
            {activePlans.map((plan) => (
              <option key={plan.id} value={plan.id}>
                {plan.active ? plan.name : fmt(S.platform.contract.inactivePlan, { name: plan.name })}
              </option>
            ))}
          </NativeSelect>
          <div className="grid gap-4 sm:grid-cols-2">
            <DateInput
              label={S.platform.create.trialEndsOn}
              value={trialEndsOn}
              onChange={setTrialEndsOn}
            />
            <DateInput label={S.platform.create.paidUntil} value={paidUntil} onChange={setPaidUntil} />
          </div>
          <Field
            label={S.platform.create.smsCredit}
            description={S.platform.create.smsCreditHint}
            inputMode="numeric"
            value={smsCredit}
            onChange={(v) => setSmsCredit(v.replace(/\D/g, '').slice(0, 6))}
          />
          <fieldset className="flex flex-col gap-4">
            <legend className="mb-2 text-sm font-semibold text-ink">
              {S.platform.create.billingTitle}
            </legend>
            <Field label={S.platform.create.billingName} value={billingName} onChange={setBillingName} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={S.platform.create.billingPhone}
                type="tel"
                inputMode="tel"
                value={billingPhone}
                onChange={setBillingPhone}
              />
              <Field
                label={S.platform.create.billingEmail}
                type="email"
                inputMode="email"
                value={billingEmail}
                onChange={setBillingEmail}
              />
            </div>
          </fieldset>
        </section>
        <section className="flex flex-col gap-3">
          <SectionHeading
            title={S.platform.create.entitlementsSection}
            description={S.platform.create.entitlementsHint}
          />
          <EntitlementChecks selected={entitlements} onChange={setEntitlements} />
        </section>
        <section className="flex flex-col gap-4">
          <SectionHeading title={S.platform.create.adminSection} />
          <Field
            label={S.platform.create.adminName}
            value={adminName}
            onChange={setAdminName}
            isRequired
            validationBehavior="aria"
          />
          <Field
            label={S.platform.create.adminUsername}
            value={adminUsername}
            onChange={(v) => setAdminUsername(sanitizeUsername(v))}
            isRequired
            validationBehavior="aria"
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={S.platform.create.adminPassword}
              type="password"
              value={adminPassword}
              onChange={setAdminPassword}
            />
            <Field
              label={S.platform.create.adminPasswordConfirm}
              type="password"
              value={adminPasswordConfirm}
              onChange={setAdminPasswordConfirm}
            />
          </div>
        </section>
        <div className="flex flex-col gap-4">
          {error ? (
            <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
              {error}
            </Alert>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" isDisabled={busy}>
              {busy ? S.platform.create.submitBusy : S.platform.create.submit}
            </Button>
            <Button type="button" variant="quiet" onPress={onCancel}>
              {S.common.cancel}
            </Button>
          </div>
        </div>
      </form>
    </ConsolePage>
  )
}
