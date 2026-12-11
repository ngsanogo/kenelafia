import { useCallback, useState, type FormEvent } from 'react'
import { ArrowLeft, Plus } from 'lucide-react'
import {
  Alert,
  Button,
  Field,
  NumberInput,
  SelectField,
  Table,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { Tariff, TariffCategory } from '@kenelafia/domain/entities'
import { formatXof } from '@kenelafia/domain/billing'
import {
  groupTariffsByCategory,
  isTariffCodeTaken,
  TARIFF_CATEGORY_ORDER,
} from '@kenelafia/domain/tariffGrid'
import { createTariff, listTariffs, seedDefaultTariffs, updateTariff } from '@/repo/billing'
import { tariffCategoryLabel } from './billingLabels'
import { userFacingError } from '@/ui/common/errorMessage'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'

/**
 * Site tariff grid: the price list a facility bills from.
 *
 * Inactive tariffs stay listed, greyed, and reactivatable. Deactivation is not deletion (past
 * invoices quote the code), so a grid that hid them would make a tariff look gone while its code
 * stayed taken — and re-adding it would collide.
 */
export function TariffGrid({
  rt,
  session,
  onBack,
}: {
  rt: AppRuntime
  session: Session
  onBack: () => void
}) {
  // `null` = loading, `[]` = genuinely empty, `loadError` = the read failed — never shown as an
  // empty grid with an offer to seed a second one (`useLoadable`).
  const load = useCallback(() => listTariffs(rt.db, rt.repos, { includeInactive: true }), [rt])
  const { data: tariffs, loadError, reload } = useLoadable(load, { fallbackMessage: S.errors.generic })
  // A WRITE that failed (add, edit, seed) — distinct from the read above.
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Setting prices is `billing:tariffs`: the till collects at the prices, it does not set them.
  const canManage = sessionCan(session, 'billing:tariffs')

  /** Wraps a mutation: single busy flag, errors surfaced, grid always reloaded from the source. */
  async function run(action: () => Promise<void>, successMessage: string) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await action()
      await reload()
      setNotice(successMessage)
    } catch (e) {
      setError(userFacingError(e))
    } finally {
      setBusy(false)
    }
  }

  const sections = groupTariffsByCategory(tariffs ?? [])

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col items-start gap-3">
        <Button variant="quiet" onPress={onBack}>
          <ArrowLeft size={16} aria-hidden /> {S.common.back}
        </Button>
        <div>
          <h1 className="text-xl font-semibold text-ink">{S.billing.tariffTitle}</h1>
          <p className="mt-1 text-sm text-muted">{S.billing.tariffSubtitle}</p>
        </div>
      </header>

      {error ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {!canManage ? <Alert tone="info">{S.billing.tariffReadOnly}</Alert> : null}

      {canManage && tariffs !== null ? (
        <AddTariffForm
          existing={tariffs}
          busy={busy}
          // On an empty grid the first act is loading the common tariffs, which is the primary then.
          primary={tariffs.length > 0}
          onAdd={(input) =>
            run(
              () => createTariff(rt.db, rt.repos, input, session.ctx).then(() => undefined),
              S.billing.tariffAdded,
            )
          }
        />
      ) : null}

      {loadError ? (
        <LoadErrorCard message={loadError} onRetry={() => void reload()} />
      ) : tariffs === null ? (
        <ListSkeleton rows={5} />
      ) : tariffs.length === 0 ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted">{S.billing.tariffEmpty}</p>
          {canManage ? (
            <Button
              variant="primary"
              isPending={busy}
              onPress={() =>
                void run(
                  () => seedDefaultTariffs(rt.db, rt.repos, session.ctx).then(() => undefined),
                  S.billing.tariffSeeded,
                )
              }
            >
              {S.billing.tariffSeed}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-8">
          {sections.map((section) => (
            <section key={section.category} className="flex flex-col gap-2">
              <h2 className="text-base font-semibold text-ink">
                {tariffCategoryLabel(section.category)}
              </h2>
              <Table caption={tariffCategoryLabel(section.category)} captionHidden>
                <thead>
                  <tr>
                    <th scope="col" className={TH_CLASS}>
                      {S.billing.tariffLabel}
                    </th>
                    {/* Fixed widths line the prices up from one category's table to the next. */}
                    <th scope="col" className={`${TH_CLASS} w-40 text-right`}>
                      {S.billing.tariffPrice}
                    </th>
                    {canManage ? (
                      <th scope="col" className={`${TH_CLASS} w-56`}>
                        <span className="sr-only">{S.billing.tariffActions}</span>
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {section.tariffs.map((tariff) => (
                    <TariffRow
                      key={tariff.id}
                      tariff={tariff}
                      canManage={canManage}
                      busy={busy}
                      onSave={(patch) =>
                        run(
                          () =>
                            updateTariff(rt.db, rt.repos, tariff.id, patch, session.ctx).then(
                              () => undefined,
                            ),
                          S.billing.tariffSaved,
                        )
                      }
                    />
                  ))}
                </tbody>
              </Table>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}

const CATEGORY_OPTIONS = TARIFF_CATEGORY_ORDER.map((category) => ({
  key: category,
  label: tariffCategoryLabel(category),
}))

function AddTariffForm({
  existing,
  busy,
  primary,
  onAdd,
}: {
  existing: readonly Tariff[]
  busy: boolean
  primary: boolean
  onAdd: (input: {
    code: string
    label: string
    category: TariffCategory
    priceXof: number
  }) => Promise<void>
}) {
  const [code, setCode] = useState('')
  const [label, setLabel] = useState('')
  const [category, setCategory] = useState<TariffCategory>('consultation')
  const [priceXof, setPriceXof] = useState<number>(0)
  const [localError, setLocalError] = useState<string | null>(null)

  const duplicate = isTariffCodeTaken(code, existing)
  const complete = code.trim() !== '' && label.trim() !== '' && Number.isFinite(priceXof)

  async function submit(e: FormEvent) {
    e.preventDefault()
    // Checked here rather than after the write: `createTariff` accepts a duplicate code, and two
    // rows with the same code make the invoice editor's choice a coin toss.
    if (duplicate) {
      setLocalError(S.billing.tariffDuplicate)
      return
    }
    setLocalError(null)
    await onAdd({ code, label, category, priceXof })
    setCode('')
    setLabel('')
    setPriceXof(0)
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field
          label={S.billing.tariffCode}
          value={code}
          onChange={setCode}
          placeholder={S.billing.tariffCodePlaceholder}
          isRequired
        />
        <Field label={S.billing.tariffLabel} value={label} onChange={setLabel} isRequired />
        <SelectField
          label={S.billing.tariffCategory}
          options={CATEGORY_OPTIONS}
          selectedKey={category}
          onChange={(k) => setCategory(k as TariffCategory)}
        />
        <NumberInput
          label={S.billing.tariffPrice}
          value={priceXof}
          onChange={setPriceXof}
          minValue={0}
          step={1}
          formatOptions={{ maximumFractionDigits: 0 }}
        />
      </div>
      {duplicate ? <p className="text-sm text-alert">{S.billing.tariffDuplicate}</p> : null}
      {localError ? <p className="text-sm text-alert">{localError}</p> : null}
      <div>
        <Button
          type="submit"
          variant={primary ? 'primary' : 'secondary'}
          isDisabled={busy || !complete || duplicate}
        >
          <Plus size={16} aria-hidden /> {S.billing.tariffAdd}
        </Button>
      </div>
    </form>
  )
}

function TariffRow({
  tariff,
  canManage,
  busy,
  onSave,
}: {
  tariff: Tariff
  canManage: boolean
  busy: boolean
  onSave: (patch: Partial<Pick<Tariff, 'label' | 'priceXof' | 'active'>>) => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [label, setLabel] = useState(tariff.label)
  const [priceXof, setPriceXof] = useState(tariff.priceXof)

  if (editing) {
    return (
      <tr>
        {/* eslint-disable-next-line jsx-a11y/control-has-associated-label -- the cell holds the row's edit form, whose every field and button carries its own label */}
        <td colSpan={canManage ? 3 : 2} className="px-3 py-3">
          <div className="flex flex-col gap-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={S.billing.tariffLabel} value={label} onChange={setLabel} />
              <NumberInput
                label={S.billing.tariffPrice}
                value={priceXof}
                onChange={setPriceXof}
                minValue={0}
                step={1}
                formatOptions={{ maximumFractionDigits: 0 }}
              />
            </div>
            <div className="flex gap-2">
              <Button
                isDisabled={busy || label.trim() === ''}
                onPress={() => {
                  void onSave({ label, priceXof }).then(() => setEditing(false))
                }}
              >
                {S.common.save}
              </Button>
              <Button
                variant="quiet"
                isDisabled={busy}
                onPress={() => {
                  setLabel(tariff.label)
                  setPriceXof(tariff.priceXof)
                  setEditing(false)
                }}
              >
                {S.common.cancel}
              </Button>
            </div>
          </div>
        </td>
      </tr>
    )
  }

  // A retired tariff stays listed, struck through and in the second ink, so its code reads as taken.
  const retired = tariff.active ? '' : 'text-muted line-through'
  return (
    <tr className={TR_CLASS}>
      <td className={TD_CLASS}>
        <span className={`font-medium ${retired}`}>{tariff.label}</span>{' '}
        <span className="text-muted">({tariff.code})</span>
      </td>
      <td className={`${TD_CLASS} text-right tabular-nums ${retired}`}>{formatXof(tariff.priceXof)}</td>
      {canManage ? (
        <td className={`${TD_CLASS} text-right whitespace-nowrap`}>
          <Button variant="quiet" isDisabled={busy} onPress={() => setEditing(true)}>
            {S.common.edit}
          </Button>
          <Button
            variant="quiet"
            isDisabled={busy}
            onPress={() => void onSave({ active: !tariff.active })}
          >
            {tariff.active ? S.billing.tariffDeactivate : S.billing.tariffReactivate}
          </Button>
        </td>
      ) : null}
    </tr>
  )
}
