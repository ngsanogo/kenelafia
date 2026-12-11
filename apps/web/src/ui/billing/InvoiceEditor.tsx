import { useCallback, useMemo, useState } from 'react'
import { ArrowLeft, Plus, Trash2, Search } from 'lucide-react'
import {
  Button,
  Card,
  FIELD_CLASS,
  IconButton,
  NumberInput,
  SEARCH_WELL_CLASS,
  SelectField,
  Field,
} from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { Invoice, InvoiceLine, Patient, Tariff, TariffCategory } from '@kenelafia/domain/entities'
import {
  estimateCoverageSplit,
  formatXof,
  invoiceGrossXof,
  lineTotalXof,
} from '@kenelafia/domain/billing'
import { createInvoice, listTariffs, seedDefaultTariffs } from '@/repo/billing'
import { formatPatientName, patientAgeLine } from '@/ui/patient/patientLabels'
import { tariffCategoryLabel } from './billingLabels'
import { CoverageEstimatePanel } from './CoverageEstimatePanel'
import { useLoadable } from '@/ui/common/useLoadable'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { clearableText } from '@/core/clearableField'

/**
 * New invoice editor: pick patient → add acts (grid or free line) → coverage estimate (non-binding)
 * → issue. Lines live in local state until the invoice is issued (no persisted draft); issuing
 * freezes everything in one action.
 */
export function InvoiceEditor({
  rt,
  session,
  onIssued,
  onCancel,
}: {
  rt: AppRuntime
  session: Session
  onIssued: (invoice: Invoice) => void
  onCancel: () => void
}) {
  const canManage = sessionCan(session, 'billing:manage')
  const [patient, setPatient] = useState<Patient | null>(null)
  const [lines, setLines] = useState<InvoiceLine[]>([])
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // The fee grid, through useLoadable: a read that fails is an alert, never "the grid is empty —
  // seed the default tariffs" (that offer, on a failed read, would write a second grid).
  const loadTariffs = useCallback(
    () => (canManage ? listTariffs(rt.db, rt.repos) : Promise.resolve<Tariff[]>([])),
    [rt, canManage],
  )
  const {
    data: tariffs,
    loadError: tariffsError,
    reload: reloadTariffs,
  } = useLoadable(loadTariffs, { fallbackMessage: S.errors.generic })

  const gross = useMemo(() => invoiceGrossXof(lines), [lines])
  const estimate = useMemo(
    () => estimateCoverageSplit(gross, patient?.coverage),
    [gross, patient?.coverage],
  )

  function addTariffLine(tariff: Tariff) {
    setLines((prev) => {
      // Same act already present → increment quantity (avoids duplicate lines).
      const idx = prev.findIndex((l) => l.tariffCode === tariff.code)
      if (idx >= 0) {
        const next = [...prev]
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 }
        return next
      }
      return [
        ...prev,
        {
          tariffCode: tariff.code,
          label: tariff.label,
          category: tariff.category,
          unitPriceXof: tariff.priceXof,
          quantity: 1,
        },
      ]
    })
  }

  function addFreeLine(line: InvoiceLine) {
    setLines((prev) => [...prev, line])
  }

  function updateQty(index: number, quantity: number) {
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, quantity } : l)))
  }

  function removeLine(index: number) {
    setLines((prev) => prev.filter((_, i) => i !== index))
  }

  async function issue() {
    setError(null)
    if (!patient) {
      setError(S.billing.errPatientRequired)
      return
    }
    if (lines.length === 0) {
      setError(S.billing.noLines)
      return
    }
    setBusy(true)
    try {
      const invoice = await createInvoice(
        rt.db,
        rt.repos,
        {
          patientId: patient.id,
          lines,
          coverage: patient.coverage,
          notes: clearableText(notes, undefined),
        },
        session.ctx,
      )
      onIssued(invoice)
    } catch {
      setError(S.billing.errGeneric)
    } finally {
      setBusy(false)
    }
  }

  if (!canManage) {
    return (
      <div className="flex flex-col items-start gap-3">
        <h1 className="text-xl font-semibold text-ink">{S.billing.newInvoice}</h1>
        <p className="text-sm text-muted">{S.billing.readOnlyHint}</p>
        <Button onPress={onCancel}>{S.billing.back}</Button>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col items-start gap-3">
        <Button variant="quiet" onPress={onCancel}>
          <ArrowLeft size={16} aria-hidden /> {S.billing.back}
        </Button>
        <h1 className="text-xl font-semibold text-ink">{S.billing.newInvoice}</h1>
      </header>

      {patient ? (
        <Card title={S.billing.selectPatient}>
          <div className="flex max-w-2xl flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold break-words text-ink">{formatPatientName(patient)}</p>
              <p className="text-sm break-words text-muted">
                {patientAgeLine(patient)} · {patient.readableId}
              </p>
            </div>
            <Button onPress={() => setPatient(null)}>{S.billing.changePatient}</Button>
          </div>
        </Card>
      ) : (
        <PatientPicker rt={rt} onSelect={setPatient} />
      )}

      {patient ? (
        <>
          <LineEditor
            tariffs={tariffs}
            tariffsError={tariffsError}
            lines={lines}
            onAddTariff={addTariffLine}
            onAddFree={addFreeLine}
            onUpdateQty={updateQty}
            onRemove={removeLine}
            onSeed={
              // Loading the common tariffs writes the price list.
              sessionCan(session, 'billing:tariffs')
                ? async () => {
                    await seedDefaultTariffs(rt.db, rt.repos, session.ctx)
                    await reloadTariffs()
                  }
                : undefined
            }
          />

          {lines.length > 0 ? (
            <CoverageEstimatePanel estimate={estimate} coverage={patient.coverage} />
          ) : null}

          <label className="flex max-w-2xl flex-col gap-2">
            <span className="text-sm font-medium text-ink">{S.billing.notes}</span>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className={`${FIELD_CLASS} min-h-20`}
            />
          </label>

          {error ? (
            <p className="text-sm font-medium text-alert" role="alert">
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line pt-4">
            <p className="text-lg font-semibold text-ink">
              {S.billing.total} : <span className="tabular-nums">{formatXof(gross)}</span>
            </p>
            <Button
              variant="primary"
              onPress={() => void issue()}
              isDisabled={lines.length === 0}
              isPending={busy}
            >
              {busy ? S.billing.issuing : S.billing.issue}
            </Button>
          </div>
        </>
      ) : null}
    </div>
  )
}

/** Patient search + selection (via in-memory index, like dossier search). */
function PatientPicker({ rt, onSelect }: { rt: AppRuntime; onSelect: (p: Patient) => void }) {
  const [query, setQuery] = useState('')
  const results = query.trim() ? rt.patientIndex.search(query) : rt.patientIndex.listRecent()

  return (
    <Card title={S.billing.selectPatient}>
      <label className={`mb-3 max-w-2xl ${SEARCH_WELL_CLASS}`}>
        <Search size={16} className="shrink-0 text-muted" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={S.billing.searchPatient}
          aria-label={S.billing.searchPatient}
          className="min-h-10 w-full min-w-0 border-0 bg-transparent py-2 text-base text-ink outline-none placeholder:text-muted"
        />
      </label>
      {results.length === 0 ? (
        <p className="text-sm text-muted">{S.billing.noPatientMatch}</p>
      ) : (
        <ul className="flex flex-col">
          {results.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => onSelect(p)}
                className="flex w-full flex-wrap items-baseline justify-between gap-x-4 rounded-md px-3 py-2 text-left transition-colors hover:bg-fill"
              >
                <span className="font-semibold break-words text-ink">{formatPatientName(p)}</span>
                <span className="text-sm text-muted">
                  {patientAgeLine(p)} · {p.readableId}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

/** Line entry grid: add from fee grid, free line, edit quantities. */
function LineEditor({
  tariffs,
  tariffsError,
  lines,
  onAddTariff,
  onAddFree,
  onUpdateQty,
  onRemove,
  onSeed,
}: {
  /** `null` while the grid is read; see `tariffsError` for a read that failed. */
  tariffs: Tariff[] | null
  tariffsError: string | null
  lines: InvoiceLine[]
  onAddTariff: (t: Tariff) => void
  onAddFree: (l: InvoiceLine) => void
  onUpdateQty: (index: number, quantity: number) => void
  onRemove: (index: number) => void
  /** Absent for a role that may not set the price list: an empty grid is then only said. */
  onSeed?: () => Promise<void>
}) {
  const [selectedCode, setSelectedCode] = useState('')
  const [showFree, setShowFree] = useState(false)

  const options = (tariffs ?? []).map((t) => ({
    key: t.code,
    label: `${t.label} — ${formatXof(t.priceXof)}`,
  }))

  return (
    <Card title={S.billing.lines}>
      {tariffsError ? (
        // A free line still bills the visit while the grid cannot be read.
        <p role="alert" className="mb-3 text-sm text-alert">
          {tariffsError}
        </p>
      ) : tariffs === null ? (
        <ListSkeleton rows={1} />
      ) : tariffs.length === 0 ? (
        <p className="mb-3 text-sm text-muted">
          {S.billing.catalogEmpty}{' '}
          {onSeed ? (
            <button
              type="button"
              onClick={() => void onSeed()}
              className="font-medium text-ink underline underline-offset-2"
            >
              {S.billing.seedCatalog}
            </button>
          ) : null}
        </p>
      ) : (
        <div className="mb-3 flex max-w-2xl items-end gap-2">
          <SelectField
            className="flex-1"
            label={S.billing.addFromCatalog}
            options={options}
            selectedKey={selectedCode}
            onChange={setSelectedCode}
          />
          <Button
            isDisabled={!selectedCode}
            onPress={() => {
              const t = tariffs.find((x) => x.code === selectedCode)
              if (t) onAddTariff(t)
            }}
          >
            <Plus size={16} aria-hidden /> {S.common.add}
          </Button>
        </div>
      )}

      {lines.length === 0 ? (
        <p className="text-sm text-muted">{S.billing.noLines}</p>
      ) : (
        <ul className="flex flex-col">
          {lines.map((line, i) => (
            <li key={i} className="flex items-end gap-3 py-2">
              <div className="min-w-0 flex-1 self-center">
                <p className="text-sm font-semibold break-words text-ink">{line.label}</p>
                <p className="text-sm text-muted tabular-nums">
                  {formatXof(line.unitPriceXof)} × {line.quantity} = {formatXof(lineTotalXof(line))}
                </p>
              </div>
              <div className="w-24">
                <NumberInput
                  aria-label={S.billing.lineQty}
                  label={S.billing.lineQty}
                  minValue={1}
                  step={1}
                  value={line.quantity}
                  onChange={(v) => onUpdateQty(i, Number.isFinite(v) ? v : 1)}
                />
              </div>
              <IconButton label={S.billing.removeLine} onPress={() => onRemove(i)}>
                <Trash2 size={16} aria-hidden />
              </IconButton>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3">
        {showFree ? (
          <FreeLineForm
            onAdd={(l) => {
              onAddFree(l)
              setShowFree(false)
            }}
            onCancel={() => setShowFree(false)}
          />
        ) : (
          <Button onPress={() => setShowFree(true)}>
            <Plus size={16} aria-hidden /> {S.billing.addFreeLine}
          </Button>
        )}
      </div>
    </Card>
  )
}

/** Small FREE line form (off-grid act): label + category + price + quantity. */
function FreeLineForm({ onAdd, onCancel }: { onAdd: (l: InvoiceLine) => void; onCancel: () => void }) {
  const [label, setLabel] = useState('')
  const [category, setCategory] = useState<TariffCategory>('other')
  const [price, setPrice] = useState(0)
  const [qty, setQty] = useState(1)

  const categories: TariffCategory[] = [
    'consultation',
    'procedure',
    'investigation',
    'medication',
    'other',
  ]

  return (
    <div className="flex max-w-2xl flex-col gap-3">
      <Field label={S.billing.lineLabel} value={label} onChange={setLabel} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <SelectField
          label={S.billing.lineCategory}
          options={categories.map((c) => ({ key: c, label: tariffCategoryLabel(c) }))}
          selectedKey={category}
          onChange={(k) => setCategory(k as TariffCategory)}
        />
        <NumberInput
          label={S.billing.lineUnitPrice}
          minValue={0}
          step={100}
          value={price}
          onChange={(v) => setPrice(Number.isFinite(v) ? Math.trunc(v) : 0)}
        />
        <NumberInput
          label={S.billing.lineQty}
          minValue={1}
          step={1}
          value={qty}
          onChange={(v) => setQty(Number.isFinite(v) ? Math.trunc(v) : 1)}
        />
      </div>
      <div className="flex gap-2">
        <Button
          isDisabled={!label.trim() || price < 0 || qty < 1}
          onPress={() =>
            onAdd({
              label: label.trim(),
              category,
              unitPriceXof: Math.trunc(price),
              quantity: Math.trunc(qty),
            })
          }
        >
          {S.common.add}
        </Button>
        <Button variant="quiet" onPress={onCancel}>
          {S.billing.cancel}
        </Button>
      </div>
    </div>
  )
}
