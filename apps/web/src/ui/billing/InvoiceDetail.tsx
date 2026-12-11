import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLoadable } from '../common/useLoadable'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { ArrowLeft, Ban, Banknote, Printer, RotateCcw, Undo2 } from 'lucide-react'
import {
  Button,
  Card,
  Field,
  IconButton,
  NumberInput,
  SegmentedControl,
  Table,
  TD_CLASS,
  TH_CLASS,
} from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { Patient, Payment, PaymentMethod } from '@kenelafia/domain/entities'
import {
  formatXof,
  invoiceGrossXof,
  invoiceBalanceXof,
  lineTotalXof,
  paymentEffectXof,
  settledXof,
  settlementStatus,
  paymentMethodRequiresReference,
} from '@kenelafia/domain/billing'
import { getInvoiceForTill, recordPayment, reversePayment, voidInvoice } from '@/repo/billing'
import { resolveMerged } from '@/repo/patients'
import { BillingError } from '@kenelafia/domain/errors'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { describeCoverage } from '@/ui/patient/coverageLabels'
import { paymentMeansLabel, paymentMethodLabel, PAYMENT_METHODS } from './billingLabels'
import { OperatorChoice } from './OperatorChoice'
import { InvoiceStatus } from './InvoiceStatus'
import { BillingReceipt } from './BillingReceipt'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { CashDayClosedBanner } from './CashDayClosedBanner'

/** Invoice detail: lines, payments, reversal, cancellation, printable receipt. */
export function InvoiceDetail({
  rt,
  session,
  site,
  invoiceId,
  onBack,
}: {
  rt: AppRuntime
  session: Session
  site: SiteSingleton
  invoiceId: string
  onBack: () => void
}) {
  const confirm = useConfirm()
  const [showReceipt, setShowReceipt] = useState(false)
  const [voiding, setVoiding] = useState(false)
  const [voidReason, setVoidReason] = useState('')
  const [reversingId, setReversingId] = useState<string | null>(null)
  const [reverseReason, setReverseReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Remount payment form after successful payment (fresh from new balance).
  const [payFormKey, setPayFormKey] = useState(0)

  // Invoice + payments + patient name, read as ONE source. A missing invoice is a settled read
  // (`found: false`), not a failure: it says "not found", while an unreadable one says so in an alert
  // — the two states stay distinct so a decrypt failure never reads as a deleted invoice.
  const load = useCallback(async () => {
    // Through the till's own read: lines are neutralised from the visit's live sensitive mark, so
    // a cashier or the desk may read them without reading the visit.
    const read = await getInvoiceForTill(rt.db, rt.repos, rt.readGuard, invoiceId)
    if (!read) return { found: false as const }
    // resolveMerged: surviving chart name even if patient was merged/tombstoned.
    const patient: Patient | undefined =
      (await resolveMerged(rt.repos, read.invoice.patientId)) ?? undefined
    return { found: true as const, invoice: read.invoice, payments: read.payments, patient }
  }, [rt, invoiceId])
  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.billing.errGeneric })

  const payments = useMemo<Payment[]>(() => (data?.found ? data.payments : []), [data])
  // "Active" payments (not reversed) → drive cancellation guard.
  const reversedIds = useMemo(
    () => new Set(payments.filter((p) => p.direction === 'reversal').map((p) => p.reversalOf)),
    [payments],
  )
  const hasActivePayments = payments.some((p) => p.direction === 'in' && !reversedIds.has(p.id))

  // Unreadable invoice: an alert + "Back" ALWAYS available (never a stuck "Loading…" with no exit).
  if (loadError) {
    return (
      <div className="flex flex-col items-start gap-4">
        <BackButton onBack={onBack} />
        <h1 className="text-xl font-semibold text-ink">{S.billing.invoiceDetail}</h1>
        <p className="text-sm font-medium text-alert" role="alert">
          {loadError}
        </p>
      </div>
    )
  }
  if (data == null) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold text-ink">{S.billing.invoiceDetail}</h1>
        <ListSkeleton rows={4} />
      </div>
    )
  }
  // Invoice missing: message + "Back" button ALWAYS available.
  if (!data.found) {
    return (
      <div className="flex flex-col items-start gap-4">
        <BackButton onBack={onBack} />
        <h1 className="text-xl font-semibold text-ink">{S.billing.invoiceDetail}</h1>
        <p className="text-sm font-medium text-alert">{S.billing.invoiceNotFound}</p>
      </div>
    )
  }
  const { invoice, patient } = data

  const gross = invoiceGrossXof(invoice.lines)
  const settled = settledXof(payments)
  const balance = invoiceBalanceXof(invoice.lines, payments)
  const isVoid = invoice.status === 'void'
  const canManage = sessionCan(session, 'billing:manage')
  // Reversing a collection is administrator-only (`billing:reverse`), not the till's.
  const canReverse = sessionCan(session, 'billing:reverse')
  const settlement = settlementStatus(invoice.lines, payments)

  async function doReverse(paymentId: string) {
    const reason = reverseReason.trim()
    if (!reason) {
      setError(S.billing.errReverseReason)
      return
    }
    if (!(await confirm({ message: S.billing.reverseConfirm, danger: true }))) return
    setBusy(true)
    setError(null)
    try {
      await reversePayment(rt.db, rt.repos, paymentId, reason, session.ctx)
      setReversingId(null)
      setReverseReason('')
      await reload()
    } catch (e) {
      if (e instanceof BillingError && e.reason === 'missing-reversal-reason') {
        setError(S.billing.errReverseReason)
      } else {
        setError(S.billing.errGeneric)
      }
    } finally {
      setBusy(false)
    }
  }

  async function doVoid() {
    setBusy(true)
    setError(null)
    try {
      await voidInvoice(rt.db, rt.repos, invoiceId, voidReason, session.ctx)
      setVoiding(false)
      await reload()
    } catch {
      setError(S.billing.errGeneric)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col items-start gap-3">
        <BackButton onBack={onBack} />
        <div className="flex w-full flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold break-words text-ink">
              {fmt(S.billing.invoiceNo, { no: invoice.readableId })}
            </h1>
            <p className="mt-1 text-sm break-words text-muted">
              {fmt(S.billing.issuedOn, { date: formatRecordedDay(invoice.issuedAt) })}
              {patient ? ` · ${formatPatientName(patient)}` : ''}
            </p>
            <p className="mt-2">
              <InvoiceStatus settlement={settlement} isVoid={isVoid} />
            </p>
          </div>
          <Button onPress={() => setShowReceipt(true)}>
            <Printer size={16} aria-hidden /> {S.billing.printReceipt}
          </Button>
        </div>
        {isVoid && invoice.voidReason ? (
          <p className="rounded-md bg-fill px-3 py-2 text-sm text-muted">
            {S.billing.statusVoid} — {invoice.voidReason}
          </p>
        ) : null}
      </header>

      <Card title={S.billing.invoiceDetail}>
        <Table caption={S.billing.invoiceDetail} captionHidden>
          <thead>
            <tr>
              <th scope="col" className={TH_CLASS}>
                {S.billing.lineLabel}
              </th>
              <th scope="col" className={`${TH_CLASS} text-right`}>
                {S.billing.lineQty}
              </th>
              <th scope="col" className={`${TH_CLASS} text-right`}>
                {S.billing.lineUnitPrice}
              </th>
              <th scope="col" className={`${TH_CLASS} text-right`}>
                {S.billing.lineTotal}
              </th>
            </tr>
          </thead>
          <tbody>
            {invoice.lines.map((line, i) => (
              <tr key={i}>
                <td className={TD_CLASS}>{line.label}</td>
                <td className={`${TD_CLASS} text-right tabular-nums`}>{line.quantity}</td>
                <td className={`${TD_CLASS} text-right tabular-nums`}>{formatXof(line.unitPriceXof)}</td>
                <td className={`${TD_CLASS} text-right tabular-nums`}>
                  {formatXof(lineTotalXof(line))}
                </td>
              </tr>
            ))}
          </tbody>
          {/* The sum under its rule: total, what was settled, what is still owed. */}
          <tfoot className="border-t border-line">
            <TotalRow label={S.billing.total} value={formatXof(gross)} strong />
            <TotalRow label={S.billing.paid} value={formatXof(settled)} />
            {/* Never a negative "still owed": what was taken beyond the bill is an overpayment. */}
            {balance < 0 ? (
              <TotalRow label={S.billing.statusOverpaid} value={formatXof(-balance)} strong />
            ) : (
              <TotalRow label={S.billing.balance} value={formatXof(balance)} strong />
            )}
          </tfoot>
        </Table>
        {invoice.coverageSnapshot ? (
          <p className="mt-3 rounded-md bg-fill px-3 py-2 text-sm text-muted">
            {S.billing.coverageOnInvoice} : {describeCoverage(invoice.coverageSnapshot)}
          </p>
        ) : null}
      </Card>

      <Card title={S.billing.payments}>
        {payments.length === 0 ? (
          <p className="text-sm text-muted">{S.billing.noPayments}</p>
        ) : (
          <ul className="flex flex-col">
            {payments.map((p) => {
              const isReversed = p.direction === 'in' && reversedIds.has(p.id)
              const isReversingThis = reversingId === p.id
              return (
                <li key={p.id} className="flex flex-col gap-3 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span
                      className={`min-w-0 flex-1 basis-56 text-sm break-words ${isReversed ? 'text-muted line-through' : 'text-ink'}`}
                    >
                      {formatRecordedDay(p.receivedAt)} · {paymentMeansLabel(p)}
                      {p.direction === 'reversal' ? ` (${S.billing.reversal})` : ''}
                      {p.reference ? ` · ${p.reference}` : ''}
                      {p.direction === 'reversal' && p.notes ? ` — ${p.notes}` : ''}
                    </span>
                    {isReversed ? (
                      <span className="inline-flex items-center gap-1 text-sm text-muted">
                        <Undo2 size={16} aria-hidden />
                        {S.billing.reversedBadge}
                      </span>
                    ) : null}
                    <span className="w-32 shrink-0 text-right text-sm font-semibold tabular-nums text-ink">
                      {formatXof(paymentEffectXof(p))}
                    </span>
                    {p.direction === 'in' && !isReversed && !isVoid && canReverse ? (
                      <IconButton
                        label={S.billing.reverse}
                        isDisabled={busy || isReversingThis}
                        onPress={() => {
                          setReversingId(p.id)
                          setReverseReason('')
                          setError(null)
                        }}
                      >
                        <RotateCcw size={16} aria-hidden />
                      </IconButton>
                    ) : null}
                  </div>
                  {isReversingThis ? (
                    <div className="flex max-w-md flex-col gap-3">
                      <Field
                        label={S.billing.reverseReason}
                        value={reverseReason}
                        onChange={setReverseReason}
                      />
                      <div className="flex flex-wrap gap-2">
                        <Button variant="danger" onPress={() => void doReverse(p.id)} isDisabled={busy}>
                          {S.billing.reverse}
                        </Button>
                        <Button
                          onPress={() => {
                            setReversingId(null)
                            setReverseReason('')
                          }}
                        >
                          {S.billing.cancel}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}

        {!isVoid && canManage ? (
          <>
            <CashDayClosedBanner rt={rt} />
            <PaymentForm
              key={payFormKey}
              balance={balance}
              insurerHint={invoice.coverageSnapshot?.payer ?? patient?.coverage?.payer}
              busy={busy}
              onSubmit={async (input) => {
                setBusy(true)
                setError(null)
                try {
                  await recordPayment(rt.db, rt.repos, { invoiceId, ...input }, session.ctx)
                  await reload()
                  setPayFormKey((k) => k + 1) // remounts a clean form on the new balance
                  return true
                } catch (e) {
                  // Message FAITHFUL to real cause (never wrongly blame "invalid amount").
                  if (e instanceof BillingError && e.reason === 'invalid-amount') {
                    setError(S.billing.errAmount)
                  } else if (e instanceof BillingError && e.reason === 'invoice-void') {
                    setError(S.billing.errInvoiceVoid)
                  } else if (e instanceof BillingError && e.reason === 'missing-reference') {
                    setError(S.billing.errMissingReference)
                  } else if (e instanceof BillingError && e.reason === 'overpayment') {
                    setError(S.billing.errOverpayment)
                  } else {
                    setError(S.billing.errGeneric)
                  }
                  return false
                } finally {
                  setBusy(false)
                }
              }}
            />
          </>
        ) : null}
      </Card>

      {error ? (
        <p className="text-sm font-medium text-alert" role="alert">
          {error}
        </p>
      ) : null}

      {/* Void: a reason, then the danger act; refused while a collection is still active. */}
      {!isVoid && canManage ? (
        <section className="flex flex-col items-start gap-3">
          {voiding ? (
            <div className="flex w-full max-w-md flex-col gap-3">
              <Field label={S.billing.voidReason} value={voidReason} onChange={setVoidReason} />
              <div className="flex flex-wrap gap-2">
                <Button variant="danger" onPress={() => void doVoid()} isDisabled={busy}>
                  {S.billing.voidInvoice}
                </Button>
                <Button onPress={() => setVoiding(false)}>{S.billing.cancel}</Button>
              </div>
            </div>
          ) : hasActivePayments ? (
            <p className="text-sm text-muted">{S.billing.voidBlockedByPayments}</p>
          ) : (
            <Button onPress={() => setVoiding(true)}>
              <Ban size={16} aria-hidden /> {S.billing.voidInvoice}
            </Button>
          )}
        </section>
      ) : null}

      {showReceipt ? (
        <BillingReceipt
          site={site}
          invoice={invoice}
          payments={payments}
          patient={patient}
          onClose={() => setShowReceipt(false)}
        />
      ) : null}
    </div>
  )
}

function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <Button variant="quiet" onPress={onBack}>
      <ArrowLeft size={16} aria-hidden /> {S.billing.back}
    </Button>
  )
}

/** A line of the invoice's sum, its amount under the line totals. */
function TotalRow({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  const tone = strong ? 'font-semibold text-ink' : 'text-muted'
  return (
    <tr>
      <th scope="row" colSpan={3} className={`px-3 pt-2 text-right text-sm ${tone}`}>
        {label}
      </th>
      <td className={`px-3 pt-2 text-right text-sm tabular-nums ${tone}`}>{value}</td>
    </tr>
  )
}

/**
 * Payment form: method + amount + reference. The amount is exact to the franc and starts at what the
 * invoice still owes; taking more than that needs the cashier to tick the overpayment, which the
 * repository refuses otherwise.
 */
function PaymentForm({
  balance,
  insurerHint,
  busy,
  onSubmit,
}: {
  /** What the invoice still owes — negative once overpaid. */
  balance: number
  /** The organisation the coverage names, offered for a third-party settlement. */
  insurerHint?: string
  busy: boolean
  onSubmit: (input: {
    method: PaymentMethod
    amountXof: number
    reference?: string
    mobileMoneyOperator?: string
    insurer?: string
    allowOverpayment?: boolean
  }) => Promise<boolean>
}) {
  const defaultAmount = balance > 0 ? balance : 0
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [amount, setAmount] = useState(defaultAmount)
  const [reference, setReference] = useState('')
  const [operator, setOperator] = useState('')
  const [insurer, setInsurer] = useState(insurerHint?.trim() ?? '')
  const [dirty, setDirty] = useState(false)
  const [overpaymentChosen, setOverpaymentChosen] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const excess = amount - Math.max(balance, 0)

  // Amount follows remaining balance WHILE user has not entered a value (`dirty`): a
  // reversal changing balance must never overwrite a deliberately typed amount. After a
  // successful payment, parent REMOUNTS this form (via `key`) → fresh from new balance.
  useEffect(() => {
    if (!dirty) setAmount(defaultAmount)
  }, [defaultAmount, dirty])

  const needsReference = paymentMethodRequiresReference(method)

  async function submitPayment() {
    setFormError(null)
    if (method === 'mobile-money' && !operator) {
      setFormError(S.billing.operatorRequired)
      return
    }
    if (method === 'insurance-tp' && !insurer.trim()) {
      setFormError(S.billing.insurerRequired)
      return
    }
    if (needsReference && !reference.trim()) {
      setFormError(S.billing.errMissingReference)
      return
    }
    const ok = await onSubmit({
      method,
      amountXof: Math.trunc(amount),
      reference: reference.trim() || undefined,
      ...(method === 'mobile-money' ? { mobileMoneyOperator: operator } : {}),
      ...(method === 'insurance-tp' ? { insurer: insurer.trim() } : {}),
      ...(excess > 0 ? { allowOverpayment: overpaymentChosen } : {}),
    })
    if (!ok) return
  }

  return (
    <section className="mt-6 flex flex-col gap-4">
      <h3 className="text-base font-semibold text-ink">{S.billing.recordPayment}</h3>
      {/* Methods listed plainly: one press picks one, cash first. */}
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-ink">{S.billing.method}</span>
        <SegmentedControl
          aria-label={S.billing.method}
          size="md"
          options={PAYMENT_METHODS.map((m) => ({ id: m, label: paymentMethodLabel(m) }))}
          selected={method}
          onSelect={(m) => {
            setMethod(m)
            setFormError(null)
          }}
        />
      </div>
      {method === 'mobile-money' ? <OperatorChoice operator={operator} onChange={setOperator} /> : null}
      {method === 'insurance-tp' ? (
        <div className="max-w-md">
          <Field
            label={S.billing.insurer}
            description={insurerHint ? S.billing.insurerHint : undefined}
            value={insurer}
            onChange={setInsurer}
          />
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <NumberInput
          label={S.billing.amount}
          minValue={0}
          // Exact francs: a step of 500 snapped a typed 2 325 to 2 500 and recorded that.
          step={1}
          value={amount}
          onChange={(v) => {
            setAmount(Number.isFinite(v) ? Math.trunc(v) : 0)
            setDirty(true)
          }}
        />
        <Field
          label={S.billing.reference}
          description={needsReference ? S.billing.referenceHint : undefined}
          value={reference}
          onChange={setReference}
        />
      </div>
      {excess > 0 ? (
        <label className="flex items-start gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={overpaymentChosen}
            onChange={(e) => setOverpaymentChosen(e.target.checked)}
            className="mt-1 size-4 shrink-0 accent-ink"
          />
          {fmt(S.billing.overpaymentChoice, { amount: formatXof(excess) })}
        </label>
      ) : null}
      <div>
        <Button
          variant="primary"
          isDisabled={amount <= 0 || (excess > 0 && !overpaymentChosen)}
          isPending={busy}
          onPress={() => void submitPayment()}
        >
          <Banknote size={16} aria-hidden />
          {busy ? S.billing.savingPayment : S.billing.savePayment}
        </Button>
      </div>
      {formError ? (
        <p className="text-sm text-alert" role="alert">
          {formError}
        </p>
      ) : null}
    </section>
  )
}
