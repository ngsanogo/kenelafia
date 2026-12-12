import { useCallback, useMemo, useState } from 'react'
import { medicationFormLabel, stockUnitLabel } from '@/ui/pharmacy/medicationText'
import { useLoadable } from '../common/useLoadable'
import {
  AlertTriangle,
  CircleCheck,
  CircleX,
  Clock,
  History,
  Layers,
  MinusCircle,
  PackagePlus,
  PlusCircle,
  ShieldAlert,
  X,
} from 'lucide-react'
import { Alert, Button, Card, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDate, formatRecordedDay } from '@/ui/agenda/agendaFormat'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import type { Patient, StockItem } from '@kenelafia/domain/entities'
import {
  listStockShelf,
  recallBatch,
  dispenseStock,
  ExpiredStockError,
  InsufficientStockError,
  type BatchRecipient,
} from '@/repo/pharmacy'
import { listPrescriptionsPendingDispense } from '@/repo/prescriptionDispensing'
import { verifyPrescriptionSeal } from '@/repo/prescriptions'
import { SealStatusBadge } from '@/ui/common/SealStatusBadge'
import { RowAction, RowStatus } from '@/ui/screens/RowAction'
import { formatMedicationLabel, hasRemainingToDispense } from '@kenelafia/domain/prescription'
import { formatPatientName } from '@/ui/patient/patientLabels'
import {
  isLowStock,
  isExpiringSoon,
  isExpired,
  nextExpiry,
  summarizeShelfAlerts,
  UNSPECIFIED_BATCH,
  type StockBatchView,
} from '@kenelafia/domain/pharmacy'
import { todayLocalIso } from '@/core/clock'
import { QueueBody } from '@/ui/common/QueueBody'
import { hydratePatientsById } from '@/ui/common/hydratePatients'
import { DispenseModal } from '@/ui/pharmacy/DispenseModal'
import { DispenseLineForm } from '@/ui/pharmacy/DispenseLineForm'
import { ReceiveForm } from '@/ui/pharmacy/ReceiveForm'
import { AddItemForm } from '@/ui/pharmacy/AddItemForm'

function patientName(patients: ReadonlyMap<string, Patient>, id: string): string {
  const p = patients.get(id)
  return p ? formatPatientName(p) : id.slice(0, 8)
}

/**
 * Pharmacy / stock module — stock table, alerts, manual movements, and prescription-linked dispensing.
 */
export function PharmacyScreen({ rt, session }: ModuleScreenProps) {
  const [adding, setAdding] = useState(false)
  const [receivingId, setReceivingId] = useState<string | null>(null)
  const [recall, setRecall] = useState<{
    label: string
    batchNumber: string
    rows: BatchRecipient[]
    patients: ReadonlyMap<string, Patient>
  } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [dispensing, setDispensing] = useState<StockItem | null>(null)
  const today = todayLocalIso()

  const load = useCallback(async () => {
    // One shelf read: on-hand and lots are derived together from the journal, with no movement
    // decrypted — not a per-item fan-out that opened every movement of every item.
    const [shelf, rxPending] = await Promise.all([
      listStockShelf(rt.db, rt.repos),
      listPrescriptionsPendingDispense(rt.db, rt.repos),
    ])
    const items = shelf.map((row) => row.item)
    const batchesByItem = new Map<string, StockBatchView[]>(
      shelf.map((row) => [row.item.id, row.batches]),
    )
    const patients = await hydratePatientsById(
      rt.repos,
      rxPending.map((p) => p.patientId),
    )
    // The pharmacist dispenses what the lines say, so the lines must still be what the prescriber
    // sealed. A broken seal shows as such and offers no dispense form (the repository refuses too).
    const sealEntries = await Promise.all(
      rxPending.map(async (rx) => [rx.id, await verifyPrescriptionSeal(rx)] as const),
    )
    return { items, batchesByItem, pending: rxPending, patients, seals: new Map(sealEntries) }
  }, [rt])
  // A failed read is an alert on both queues, never "empty shelf" — a pharmacy that shows no stock and
  // no expired lot because the read failed is a patient-safety risk, not a blank screen.
  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.errors.generic })
  const items = data?.items ?? null
  const pending = data?.pending ?? null
  const batchesByItem = useMemo(() => data?.batchesByItem ?? new Map<string, StockBatchView[]>(), [data])
  const patients = data?.patients ?? new Map<string, Patient>()
  const seals = data?.seals ?? new Map<string, boolean>()

  const batchesOf = useCallback(
    (id: string): StockBatchView[] => batchesByItem.get(id) ?? [],
    [batchesByItem],
  )
  // Expiry is a per-lot fact: an item is "expiring"/"expired" if any in-stock lot is.
  const itemExpiring = useCallback(
    (it: StockItem) => batchesOf(it.id).some((b) => isExpiringSoon(b, today)),
    [batchesOf, today],
  )
  const itemExpired = useCallback(
    (it: StockItem) => batchesOf(it.id).some((b) => isExpired(b, today)),
    [batchesOf, today],
  )

  const shelfAlertCounts = useMemo(() => {
    if (items == null) return null
    const rows = items.map((item) => ({
      item,
      batches: batchesByItem.get(item.id) ?? [],
    }))
    return summarizeShelfAlerts(rows, today)
  }, [items, batchesByItem, today])
  const stockOptions = useMemo(
    () =>
      (items ?? []).map((it) => ({
        key: it.id,
        label: `${it.label} (${it.quantityOnHand} ${stockUnitLabel(it.unit)})`,
      })),
    [items],
  )

  async function doRecall(item: StockItem, batchNumber: string) {
    const rows = await recallBatch(rt.db, rt.repos, item.id, batchNumber)
    // Their own patients: those of the queue are the ones still waiting, not those who received it.
    const patients = await hydratePatientsById(
      rt.repos,
      rows.flatMap((row) => row.patientId ?? []),
    )
    setRecall({ label: item.label, batchNumber, rows, patients })
  }

  async function confirmDispense(item: StockItem, qty: number) {
    setDispensing(null)
    try {
      await dispenseStock(rt.db, rt.repos, item.id, qty, session.ctx)
      void reload()
    } catch (err) {
      setNotice(
        err instanceof InsufficientStockError
          ? S.pharmacy.insufficient
          : err instanceof ExpiredStockError
            ? S.pharmacy.expiredRefused
            : S.settings.usersError,
      )
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-ink">{S.pharmacy.title}</h1>
          <p className="mt-1 text-sm text-muted">{S.pharmacy.hint}</p>
        </div>
        {!adding ? (
          <Button
            onPress={() => {
              setNotice(null)
              setAdding(true)
            }}
          >
            <PackagePlus size={16} aria-hidden /> {S.pharmacy.addItem}
          </Button>
        ) : null}
      </div>

      {shelfAlertCounts != null &&
      (shelfAlertCounts.low > 0 || shelfAlertCounts.expired > 0 || shelfAlertCounts.expiringSoon > 0) ? (
        <Alert tone="warn" icon={<AlertTriangle size={16} className="text-warn" aria-hidden />}>
          <ul className="flex flex-wrap gap-x-6 gap-y-1">
            {shelfAlertCounts.low > 0 ? (
              <li>{fmt(S.pharmacy.alertsLow, { n: shelfAlertCounts.low })}</li>
            ) : null}
            {shelfAlertCounts.expired > 0 ? (
              <li>{fmt(S.pharmacy.alertsExpired, { n: shelfAlertCounts.expired })}</li>
            ) : null}
            {shelfAlertCounts.expiringSoon > 0 ? (
              <li>{fmt(S.pharmacy.alertsExpiring, { n: shelfAlertCounts.expiringSoon })}</li>
            ) : null}
          </ul>
        </Alert>
      ) : null}

      {notice ? <Alert tone="info">{notice}</Alert> : null}

      {recall ? (
        <Card
          title={fmt(S.pharmacy.recallTitle, { batch: recall.batchNumber, name: recall.label })}
          action={
            <Button variant="quiet" onPress={() => setRecall(null)}>
              <X size={16} aria-hidden /> {S.common.close}
            </Button>
          }
        >
          {recall.rows.length === 0 ? (
            <p className="text-sm text-muted">{S.pharmacy.recallEmpty}</p>
          ) : (
            <Table caption={S.pharmacy.recall} captionHidden>
              <thead>
                <tr>
                  <th scope="col" className={TH_CLASS}>
                    {S.common.date}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {S.common.patient}
                  </th>
                  <th scope="col" className={`${TH_CLASS} text-right`}>
                    {S.pharmacy.receiveQty}
                  </th>
                </tr>
              </thead>
              <tbody>
                {recall.rows.map((r) => (
                  <tr key={r.movementId} className={TR_CLASS}>
                    <td className={`${TD_CLASS} whitespace-nowrap text-muted tabular-nums`}>
                      {formatRecordedDay(r.at)}
                    </td>
                    <td className={`${TD_CLASS} font-semibold`}>
                      {r.patientId
                        ? patientName(recall.patients, r.patientId)
                        : S.pharmacy.recallNoPatient}
                    </td>
                    <td className={`${TD_CLASS} text-right tabular-nums`}>{r.quantity}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      ) : null}

      {adding ? (
        <AddItemForm
          rt={rt}
          ctx={session.ctx}
          onCancel={() => setAdding(false)}
          onAdded={(label) => {
            setAdding(false)
            setNotice(fmt(S.pharmacy.added, { name: label }))
            void reload()
          }}
        />
      ) : null}

      <Card
        title={
          <>
            {S.pharmacy.pendingTitle}
            <span className="ml-2 font-normal text-muted tabular-nums">{pending?.length ?? '…'}</span>
          </>
        }
      >
        <QueueBody
          loading={pending == null}
          empty={(pending?.length ?? 0) === 0}
          emptyMessage={S.pharmacy.pendingEmpty}
          loadError={loadError}
        >
          <ul className="flex flex-col gap-6">
            {(pending ?? []).map((rx) => {
              const sealIntact = seals.get(rx.id) === true
              return (
                <li key={rx.id} className="flex flex-col">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line pb-2">
                    <h3 className="text-base font-semibold break-words text-ink">
                      {fmt(S.pharmacy.pendingFor, {
                        date: formatRecordedDay(rx.prescribedAt),
                        name: patientName(patients, rx.patientId),
                      })}
                    </h3>
                    <SealStatusBadge
                      intact={sealIntact}
                      intactLabel={S.prescription.sealIntact}
                      brokenLabel={S.prescription.sealBroken}
                    />
                  </div>
                  {sealIntact ? null : (
                    <p role="alert" className="mt-2 flex items-start gap-1 text-sm text-alert">
                      <span className="flex h-5 shrink-0 items-center">
                        <ShieldAlert size={16} aria-hidden />
                      </span>
                      {S.pharmacy.sealBrokenNoDispense}
                    </p>
                  )}
                  <ul className="flex flex-col">
                    {rx.lines.map((line, lineIndex) => {
                      if (!sealIntact) {
                        return (
                          <li key={lineIndex} className="py-2 text-sm break-words text-muted">
                            {formatMedicationLabel(line)}
                          </li>
                        )
                      }
                      if (!hasRemainingToDispense(line)) {
                        return (
                          <li
                            key={lineIndex}
                            className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm"
                          >
                            <span className="break-words text-muted">{formatMedicationLabel(line)}</span>
                            <span className="inline-flex items-center gap-1 text-ink">
                              <CircleCheck size={16} aria-hidden /> {S.pharmacy.lineDone}
                            </span>
                          </li>
                        )
                      }
                      return (
                        <DispenseLineForm
                          key={lineIndex}
                          rx={rx}
                          lineIndex={lineIndex}
                          line={line}
                          stockOptions={stockOptions}
                          stockItems={items ?? []}
                          rt={rt}
                          ctx={session.ctx}
                          onDone={() => {
                            setNotice(S.pharmacy.dispensedFromRx)
                            void reload()
                          }}
                          onError={setNotice}
                        />
                      )
                    })}
                  </ul>
                </li>
              )
            })}
          </ul>
        </QueueBody>
      </Card>

      <Card
        title={
          <>
            {S.pharmacy.stockTitle}
            <span className="ml-2 font-normal text-muted tabular-nums">{items?.length ?? '…'}</span>
          </>
        }
      >
        <QueueBody
          loading={items == null}
          empty={(items?.length ?? 0) === 0}
          emptyMessage={S.pharmacy.empty}
          loadError={loadError}
          skeletonRows={5}
        >
          {/* Sized by its section, not by its rows: a wide table scrolls in its own region. */}
          <Table caption={S.pharmacy.stockTitle} captionHidden>
            <thead>
              <tr>
                <th scope="col" className={TH_CLASS}>
                  {S.pharmacy.itemLabel}
                </th>
                <th scope="col" className={`${TH_CLASS} text-right`}>
                  {S.pharmacy.colOnHand}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.common.status}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.pharmacy.expiryDate}
                </th>
                <th scope="col" className={TH_CLASS}>
                  <span className="sr-only">{S.common.actions}</span>
                </th>
              </tr>
            </thead>
            {(items ?? []).map((it) => {
              const low = isLowStock(it)
              const expired = itemExpired(it)
              const expiring = itemExpiring(it)
              const batches = batchesOf(it.id)
              const soonest = nextExpiry(batches)
              return (
                // One body per article: the article, its lots (FEFO order), its receipt form.
                <tbody key={it.id}>
                  <tr className={TR_CLASS}>
                    <td className={TD_CLASS}>
                      <span className="font-semibold text-ink">{it.label}</span>
                      {it.form ? (
                        <span className="ml-1 text-muted">({medicationFormLabel(it.form)})</span>
                      ) : null}
                    </td>
                    <td
                      className={`${TD_CLASS} text-right whitespace-nowrap tabular-nums ${low ? 'font-semibold text-warn' : ''}`}
                    >
                      {it.quantityOnHand} {stockUnitLabel(it.unit)}
                    </td>
                    <td className={TD_CLASS}>
                      <StockStatus low={low} expired={expired} expiring={expiring} />
                    </td>
                    <td className={`${TD_CLASS} whitespace-nowrap tabular-nums`}>
                      {soonest ? formatRecordedDate(soonest) : null}
                    </td>
                    <td className="px-3 align-baseline">
                      <div className="flex justify-end gap-1 whitespace-nowrap">
                        <RowAction
                          icon={PlusCircle}
                          label={S.pharmacy.receive}
                          onPress={() => {
                            setNotice(null)
                            setReceivingId(receivingId === it.id ? null : it.id)
                          }}
                        />
                        <RowAction
                          icon={MinusCircle}
                          label={S.pharmacy.dispense}
                          onPress={() => setDispensing(it)}
                        />
                      </div>
                    </td>
                  </tr>
                  {batches.map((b) => {
                    const named = b.batchNumber !== UNSPECIFIED_BATCH
                    return (
                      <tr key={b.batchNumber} className={`${TR_CLASS} text-muted`}>
                        <td className={`${TD_CLASS} pl-8`}>
                          <span className="inline-flex items-baseline gap-2">
                            <Layers size={16} className="shrink-0 self-center" aria-hidden />
                            <span className="font-mono break-all text-ink">{b.batchNumber}</span>
                          </span>
                        </td>
                        <td className={`${TD_CLASS} text-right whitespace-nowrap tabular-nums`}>
                          {b.quantityOnHand} {stockUnitLabel(it.unit)}
                        </td>
                        <td className={TD_CLASS}>
                          <StockStatus
                            low={false}
                            expired={isExpired(b, today)}
                            expiring={isExpiringSoon(b, today)}
                          />
                        </td>
                        <td className={`${TD_CLASS} whitespace-nowrap tabular-nums`}>
                          {b.expiryDate ? formatRecordedDate(b.expiryDate) : null}
                        </td>
                        <td className="px-3 text-right align-baseline">
                          {named ? (
                            <RowAction
                              icon={History}
                              label={S.pharmacy.recall}
                              onPress={() => void doRecall(it, b.batchNumber)}
                            />
                          ) : null}
                        </td>
                      </tr>
                    )
                  })}
                  {receivingId === it.id ? (
                    <tr>
                      <td colSpan={5} className="px-3 pb-4">
                        <ReceiveForm
                          item={it}
                          rt={rt}
                          ctx={session.ctx}
                          onCancel={() => setReceivingId(null)}
                          onReceived={() => {
                            setReceivingId(null)
                            void reload()
                          }}
                        />
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              )
            })}
          </Table>
        </QueueBody>
      </Card>

      {dispensing ? (
        <DispenseModal
          item={dispensing}
          batches={batchesOf(dispensing.id)}
          todayIso={today}
          onClose={() => setDispensing(null)}
          onConfirm={(qty) => void confirmDispense(dispensing, qty)}
        />
      ) : null}
    </div>
  )
}

/**
 * The state of an article or a lot, written: an icon and a word for each fact that holds, the tone
 * only repeating it. Nothing at all when the stock is in order.
 */
function StockStatus({ low, expired, expiring }: { low: boolean; expired: boolean; expiring: boolean }) {
  if (!low && !expired && !expiring) return null
  return (
    <span className="inline-flex flex-col gap-1">
      {expired ? (
        <RowStatus icon={CircleX} label={S.pharmacy.expired} className="font-semibold text-alert" />
      ) : expiring ? (
        <RowStatus icon={Clock} label={S.pharmacy.expiringSoon} className="font-semibold text-warn" />
      ) : null}
      {low ? (
        <RowStatus icon={AlertTriangle} label={S.pharmacy.low} className="font-semibold text-warn" />
      ) : null}
    </span>
  )
}
