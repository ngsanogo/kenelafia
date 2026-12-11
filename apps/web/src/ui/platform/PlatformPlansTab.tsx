import { useState, type FormEvent, type ReactNode } from 'react'
import { AlertTriangle, Pencil, Plus, Tags, Trash2 } from 'lucide-react'
import {
  isPlanId,
  moduleDependencyField,
  SELLABLE_MODULE_IDS,
  type ModuleId,
  type PlanFields,
  type PlatformPlan,
} from '@kenelafia/api-contract'
import {
  PlatformHttpError,
  createPlatformPlan,
  deletePlatformPlan,
  updatePlatformPlan,
} from '@/api/platform'
import { S, fmt } from '@/i18n'
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  Field,
  IconButton,
  SectionHeading,
  Table,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { moduleLabel, planPrice, toMainUnits, toMinorUnits } from './contractLabels'

/**
 * The operator's offers: what the professional page publishes, edited here. Prices are
 * typed in the currency's main unit and stored in its minor unit (ISO 4217; XOF has none). An offer
 * a facility holds is deactivated, never deleted — the server refuses, and the table says why.
 */
export function PlatformPlansTab({
  plans,
  onChanged,
}: {
  plans: readonly PlatformPlan[]
  onChanged: () => Promise<void>
}) {
  const [editing, setEditing] = useState<PlatformPlan | 'new' | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function remove(plan: PlatformPlan) {
    setError(null)
    setConfirmDelete(null)
    try {
      await deletePlatformPlan(plan.id)
      await onChanged()
    } catch (err) {
      setError(
        err instanceof PlatformHttpError && err.code === 'plan.in_use'
          ? S.platform.plans.inUse
          : S.platform.console.actionError,
      )
    }
  }

  if (editing) {
    return (
      <PlanForm
        plan={editing === 'new' ? null : editing}
        onCancel={() => setEditing(null)}
        onSaved={async () => {
          setEditing(null)
          await onChanged()
        }}
      />
    )
  }

  return (
    <section className="flex flex-col gap-4">
      <SectionHeading title={S.platform.plans.title} description={S.platform.plans.hint} />
      <Button variant="primary" className="self-start" onPress={() => setEditing('new')}>
        <Plus size={16} aria-hidden />
        {S.platform.plans.create}
      </Button>
      {error ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {error}
        </Alert>
      ) : null}
      {plans.length === 0 ? (
        <EmptyState icon={<Tags size={32} />} title={S.platform.plans.empty} />
      ) : (
        <Table caption={S.platform.plans.caption} captionHidden>
          <thead>
            <tr>
              <th scope="col" className={TH_CLASS}>
                {S.platform.plans.colName}
              </th>
              <th scope="col" className={`${TH_CLASS} text-right`}>
                {S.platform.plans.colMonthly}
              </th>
              <th scope="col" className={`${TH_CLASS} text-right`}>
                {S.platform.plans.colYearly}
              </th>
              <th scope="col" className={`${TH_CLASS} text-right`}>
                {S.platform.plans.colPractitioners}
              </th>
              <th scope="col" className={`${TH_CLASS} text-right`}>
                {S.platform.plans.colSms}
              </th>
              <th scope="col" className={TH_CLASS}>
                {S.platform.plans.colModules}
              </th>
              <th scope="col" className={`${TH_CLASS} text-right`}>
                {S.platform.plans.colSites}
              </th>
              <th scope="col" className={`${TH_CLASS} text-right`}>
                {S.platform.plans.colActions}
              </th>
            </tr>
          </thead>
          <tbody>
            {plans.map((plan) => (
              <tr key={plan.id} className={TR_CLASS}>
                <td className={`${TD_CLASS} min-w-48`}>
                  <p className="font-medium">{plan.name}</p>
                  <p className="font-mono text-xs text-muted">{plan.id}</p>
                  <span className="mt-1 flex flex-wrap gap-1">
                    {!plan.active ? <Badge tone="warn">{S.platform.plans.inactive}</Badge> : null}
                    {plan.highlighted ? (
                      <Badge tone="primary">{S.platform.plans.highlighted}</Badge>
                    ) : null}
                  </span>
                </td>
                <td className={`${TD_CLASS} text-right tabular-nums`}>
                  {planPrice(plan.monthlyPrice, plan.currency)}
                </td>
                <td className={`${TD_CLASS} text-right tabular-nums`}>
                  {plan.yearlyPrice !== null
                    ? planPrice(plan.yearlyPrice, plan.currency)
                    : S.platform.plans.none}
                </td>
                <td className={`${TD_CLASS} text-right tabular-nums`}>
                  {plan.maxPractitioners ?? S.platform.plans.unlimited}
                </td>
                <td className={`${TD_CLASS} text-right tabular-nums`}>{plan.smsPerMonth}</td>
                <td className={TD_CLASS}>
                  {plan.modules.length > 0
                    ? plan.modules.map(moduleLabel).join(', ')
                    : S.platform.plans.none}
                </td>
                <td className={`${TD_CLASS} text-right tabular-nums`}>{plan.siteCount}</td>
                <td className={`${TD_CLASS} min-w-32`}>
                  <div className="flex flex-wrap items-start justify-end gap-1">
                    <IconButton
                      label={fmt(S.platform.plans.editAria, { name: plan.name })}
                      onPress={() => setEditing(plan)}
                    >
                      <Pencil size={16} aria-hidden />
                    </IconButton>
                    {confirmDelete === plan.id ? (
                      <span className="inline-flex flex-col items-end gap-1 whitespace-nowrap">
                        <Button variant="danger" onPress={() => void remove(plan)}>
                          {S.platform.plans.deleteConfirm}
                        </Button>
                        <Button variant="quiet" onPress={() => setConfirmDelete(null)}>
                          {S.common.cancel}
                        </Button>
                      </span>
                    ) : (
                      <IconButton
                        label={fmt(S.platform.plans.deleteAria, { name: plan.name })}
                        onPress={() => setConfirmDelete(plan.id)}
                      >
                        <Trash2 size={16} aria-hidden />
                      </IconButton>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </section>
  )
}

function PlanForm({
  plan,
  onCancel,
  onSaved,
}: {
  plan: PlatformPlan | null
  onCancel: () => void
  onSaved: () => Promise<void>
}) {
  const [id, setId] = useState(plan?.id ?? '')
  const [name, setName] = useState(plan?.name ?? '')
  const [tagline, setTagline] = useState(plan?.tagline ?? '')
  const [currency, setCurrency] = useState(plan?.currency ?? 'XOF')
  const [monthly, setMonthly] = useState(plan ? toMainUnits(plan.monthlyPrice, plan.currency) : '')
  const [yearly, setYearly] = useState(
    plan?.yearlyPrice != null ? toMainUnits(plan.yearlyPrice, plan.currency) : '',
  )
  const [practitioners, setPractitioners] = useState(plan?.maxPractitioners?.toString() ?? '')
  const [sms, setSms] = useState(plan?.smsPerMonth.toString() ?? '0')
  const [modules, setModules] = useState(() => new Set<ModuleId>(plan?.modules ?? []))
  const [highlighted, setHighlighted] = useState(plan?.highlighted ?? false)
  const [active, setActive] = useState(plan?.active ?? true)
  const [sortOrder, setSortOrder] = useState(plan?.sortOrder.toString() ?? '0')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    if (!plan && !isPlanId(id)) return setError(S.platform.plans.form.errId)
    if (!name.trim()) return setError(S.platform.plans.form.errName)
    if (!/^[A-Z]{3}$/.test(currency)) return setError(S.platform.plans.form.errCurrency)
    const monthlyPrice = toMinorUnits(monthly, currency)
    const yearlyPrice = yearly.trim() ? toMinorUnits(yearly, currency) : null
    if (monthlyPrice === null || (yearly.trim() && yearlyPrice === null)) {
      return setError(S.platform.plans.form.errPrice)
    }
    const chosen = SELLABLE_MODULE_IDS.filter((m) => modules.has(m))
    if (moduleDependencyField(Object.fromEntries(chosen.map((id) => [id, true])))) {
      return setError(S.platform.console.entitlementsDependency)
    }
    const fields: PlanFields = {
      name: name.trim(),
      tagline: tagline.trim(),
      currency,
      monthlyPrice,
      yearlyPrice,
      maxPractitioners: practitioners.trim() ? Number(practitioners) : null,
      smsPerMonth: Number(sms || '0'),
      modules: chosen,
      highlighted,
      sortOrder: Number(sortOrder || '0'),
      active,
    }
    setBusy(true)
    try {
      if (plan) await updatePlatformPlan(plan.id, fields)
      else await createPlatformPlan({ id, ...fields })
      await onSaved()
    } catch (err) {
      setError(
        err instanceof PlatformHttpError && err.code === 'plan.id_taken'
          ? S.platform.plans.form.errIdTaken
          : S.platform.plans.form.errGeneric,
      )
      setBusy(false)
    }
  }

  const digitsOnly = (v: string) => v.replace(/\D/g, '').slice(0, 7)

  return (
    <form onSubmit={(e) => void submit(e)} className="flex max-w-xl flex-col gap-6">
      <h2 className="text-lg font-semibold text-ink">
        {plan
          ? fmt(S.platform.plans.form.titleEdit, { name: plan.name })
          : S.platform.plans.form.titleNew}
      </h2>
      {plan ? null : (
        <Field
          label={S.platform.plans.form.id}
          description={S.platform.plans.form.idHint}
          value={id}
          onChange={(v) =>
            setId(
              v
                .toLowerCase()
                .replace(/[^a-z0-9-]/g, '')
                .slice(0, 40),
            )
          }
          isRequired
          validationBehavior="aria"
        />
      )}
      <Field
        label={S.platform.plans.form.name}
        value={name}
        onChange={setName}
        maxLength={80}
        isRequired
        validationBehavior="aria"
      />
      <Field
        label={S.platform.plans.form.tagline}
        value={tagline}
        onChange={setTagline}
        maxLength={200}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field
          label={S.platform.plans.form.currency}
          value={currency}
          onChange={(v) =>
            setCurrency(
              v
                .toUpperCase()
                .replace(/[^A-Z]/g, '')
                .slice(0, 3),
            )
          }
        />
        <Field
          label={S.platform.plans.form.monthlyPrice}
          inputMode="decimal"
          value={monthly}
          onChange={setMonthly}
          isRequired
          validationBehavior="aria"
        />
        <Field
          label={S.platform.plans.form.yearlyPrice}
          inputMode="decimal"
          value={yearly}
          onChange={setYearly}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field
          label={S.platform.plans.form.maxPractitioners}
          inputMode="numeric"
          value={practitioners}
          onChange={(v) => setPractitioners(digitsOnly(v).slice(0, 5))}
        />
        <Field
          label={S.platform.plans.form.smsPerMonth}
          inputMode="numeric"
          value={sms}
          onChange={(v) => setSms(digitsOnly(v))}
        />
        <Field
          label={S.platform.plans.form.sortOrder}
          inputMode="numeric"
          value={sortOrder}
          onChange={(v) => setSortOrder(digitsOnly(v).slice(0, 4))}
        />
      </div>
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-2 text-sm font-medium text-ink">{S.platform.plans.form.modules}</legend>
        {SELLABLE_MODULE_IDS.map((m) => (
          <Check
            key={m}
            checked={modules.has(m)}
            onChange={(on) => {
              const next = new Set(modules)
              if (on) next.add(m)
              else next.delete(m)
              setModules(next)
            }}
          >
            {moduleLabel(m)}
          </Check>
        ))}
      </fieldset>
      <div className="flex flex-col gap-1">
        <Check checked={active} onChange={setActive}>
          {S.platform.plans.form.active}
        </Check>
        <Check checked={highlighted} onChange={setHighlighted}>
          {S.platform.plans.form.highlighted}
        </Check>
      </div>
      {error ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {error}
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" isDisabled={busy}>
          {busy ? S.platform.plans.form.saving : S.platform.plans.form.save}
        </Button>
        <Button type="button" variant="quiet" onPress={onCancel}>
          {S.common.cancel}
        </Button>
      </div>
    </form>
  )
}

function Check({
  checked,
  onChange,
  children,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  children: ReactNode
}) {
  return (
    <label className="flex min-h-8 items-center gap-2 text-sm text-ink">
      <input
        type="checkbox"
        className="size-4 shrink-0 accent-ink"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {children}
    </label>
  )
}
