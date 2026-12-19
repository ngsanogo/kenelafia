import { useState, type FormEvent } from 'react'
import { AlertTriangle, Check } from 'lucide-react'
import {
  SELLABLE_MODULE_IDS,
  type ModuleId,
  type PlatformPlan,
  type SiteSummary,
} from '@kenelafia/api-contract'
import {
  PlatformHttpError,
  grantPlatformSmsCredit,
  setPlatformSiteSubscription,
  updatePlatformSiteModules,
} from '@/api/platform'
import { S, fmt } from '@/i18n'
import { DateField, Alert, Button, Field, NativeSelect, SectionHeading } from '@/ui/common/primitives'
import { moduleLabel } from './contractLabels'

/**
 * A facility's contract as the operator records it: the offer, the trial's and the
 * payment's last days, the billing contact — then, when the offer's options differ from what the
 * facility has, the switch that turns them on, and the message credit. Each part saves on its own:
 * a contract, an entitlement and a credit grant are three acts in the platform journal.
 */
export function SiteContractPanel({
  site,
  plans,
  onChanged,
}: {
  site: SiteSummary
  plans: readonly PlatformPlan[]
  onChanged: () => Promise<void>
}) {
  return (
    <div className="flex flex-col gap-8">
      <ContractForm site={site} plans={plans} onChanged={onChanged} />
      <PlanModules site={site} plans={plans} onChanged={onChanged} />
      <SmsCreditForm site={site} onChanged={onChanged} />
    </div>
  )
}

function ContractForm({
  site,
  plans,
  onChanged,
}: {
  site: SiteSummary
  plans: readonly PlatformPlan[]
  onChanged: () => Promise<void>
}) {
  const current = site.subscription
  const [planId, setPlanId] = useState(current.planId ?? '')
  const [trialEndsOn, setTrialEndsOn] = useState(current.trialEndsOn ?? '')
  const [paidUntil, setPaidUntil] = useState(current.paidUntil ?? '')
  const [name, setName] = useState(current.billingContact.name)
  const [phone, setPhone] = useState(current.billingContact.phone)
  const [email, setEmail] = useState(current.billingContact.email)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // An offer no longer sold stays selectable for the facility that holds it: its contract keeps
  // its terms.
  const offered = plans.filter((p) => p.active || p.id === current.planId)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setSaved(false)
    setError(null)
    try {
      await setPlatformSiteSubscription(site.siteId, {
        planId: planId || null,
        trialEndsOn: trialEndsOn || null,
        paidUntil: paidUntil || null,
        billingContact: { name: name.trim(), phone: phone.trim(), email: email.trim() },
      })
      setSaved(true)
      await onChanged()
    } catch (err) {
      const code = err instanceof PlatformHttpError ? err.code : ''
      setError(
        code === 'plan.not_found'
          ? S.platform.contract.errPlanGone
          : code === 'validation.failed'
            ? S.platform.contract.errContact
            : S.platform.console.actionError,
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <SectionHeading
        level="h3"
        title={S.platform.contract.title}
        description={S.platform.contract.hint}
      />
      <NativeSelect
        label={S.platform.contract.plan}
        value={planId}
        onChange={(e) => setPlanId(e.target.value)}
      >
        <option value="">{S.platform.contract.noPlan}</option>
        {offered.map((plan) => (
          <option key={plan.id} value={plan.id}>
            {plan.active ? plan.name : fmt(S.platform.contract.inactivePlan, { name: plan.name })}
          </option>
        ))}
      </NativeSelect>
      <div className="grid gap-4 sm:grid-cols-2">
        <DateField
          label={S.platform.contract.trialEndsOn}
          value={trialEndsOn}
          onChange={setTrialEndsOn}
        />
        <DateField label={S.platform.contract.paidUntil} value={paidUntil} onChange={setPaidUntil} />
      </div>
      <fieldset className="flex flex-col gap-4">
        <legend className="mb-2 text-sm font-semibold text-ink">
          {S.platform.contract.billingTitle}
        </legend>
        <Field label={S.platform.contract.billingName} value={name} onChange={setName} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={S.platform.contract.billingPhone}
            type="tel"
            inputMode="tel"
            value={phone}
            onChange={setPhone}
          />
          <Field
            label={S.platform.contract.billingEmail}
            type="email"
            inputMode="email"
            value={email}
            onChange={setEmail}
          />
        </div>
      </fieldset>
      {error ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {error}
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" isDisabled={busy}>
          {busy ? S.platform.contract.saving : S.platform.contract.save}
        </Button>
        {saved ? (
          <span role="status" className="inline-flex items-center gap-1 text-sm text-ok">
            <Check size={16} aria-hidden />
            {S.platform.contract.saved}
          </span>
        ) : null}
      </div>
    </form>
  )
}

/** The offer's options against the facility's: equal, nothing to say; different, one switch. */
function PlanModules({
  site,
  plans,
  onChanged,
}: {
  site: SiteSummary
  plans: readonly PlatformPlan[]
  onChanged: () => Promise<void>
}) {
  const plan = plans.find((p) => p.id === site.subscription.planId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  if (!plan) return null
  const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  const wanted = [...plan.modules].sort(byCodeUnit).join(',')
  const held = [...site.entitlements].sort(byCodeUnit).join(',')
  if (wanted === held) return null

  async function apply(modules: readonly ModuleId[]) {
    setBusy(true)
    setError(false)
    try {
      const moduleFlags: Partial<Record<ModuleId, boolean>> = {}
      for (const id of SELLABLE_MODULE_IDS) if (modules.includes(id)) moduleFlags[id] = true
      await updatePlatformSiteModules(site.siteId, moduleFlags)
      await onChanged()
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
      <div className="flex flex-col items-start gap-2">
        <span>
          {fmt(S.platform.contract.modulesDiffer, {
            plan: plan.name,
            modules:
              plan.modules.length > 0
                ? plan.modules.map(moduleLabel).join(', ')
                : S.platform.contract.modulesNone,
          })}
        </span>
        <Button isDisabled={busy} onPress={() => void apply(plan.modules)}>
          {S.platform.contract.modulesApply}
        </Button>
        {error ? <span role="alert">{S.platform.console.actionError}</span> : null}
      </div>
    </Alert>
  )
}

/** The operator's credit grant, with a note for the platform journal. */
function SmsCreditForm({ site, onChanged }: { site: SiteSummary; onChanged: () => Promise<void> }) {
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setDone(null)
    setError(null)
    const count = Number(amount)
    if (!Number.isInteger(count) || count < 1 || count > 100_000) {
      setError(S.platform.credit.errAmount)
      return
    }
    setBusy(true)
    try {
      const result = await grantPlatformSmsCredit(site.siteId, count, note.trim())
      setDone(result.balance)
      setAmount('')
      setNote('')
      await onChanged()
    } catch {
      setError(S.platform.console.actionError)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <SectionHeading
        level="h3"
        title={S.platform.credit.title}
        description={fmt(S.platform.credit.balance, { count: String(site.smsBalance) })}
      />
      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
        <Field
          label={S.platform.credit.amount}
          inputMode="numeric"
          value={amount}
          onChange={(v) => setAmount(v.replace(/\D/g, '').slice(0, 6))}
        />
        <Field label={S.platform.credit.note} value={note} onChange={setNote} maxLength={200} />
      </div>
      {error ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {error}
        </Alert>
      ) : null}
      {done !== null ? (
        <p role="status" className="text-sm text-ok">
          {fmt(S.platform.credit.done, { count: String(done) })}
        </p>
      ) : null}
      <Button type="submit" className="self-start" isDisabled={busy}>
        {busy ? S.platform.credit.busy : S.platform.credit.submit}
      </Button>
    </form>
  )
}
