import { useEffect, useState } from 'react'
import { Banknote, Coins, HandHeart, ShieldCheck, Smartphone } from 'lucide-react'
import { Button, Field, ModalShell, NumberInput } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import { formatXof, paymentMethodRequiresReference } from '@kenelafia/domain/billing'
import type { PaymentMethod } from '@kenelafia/domain/entities'
import { recordFullCashPayment, recordPayment } from '@/repo/billing'
import { paymentMethodLabel } from './billingLabels'
import { OperatorChoice } from './OperatorChoice'

type PanelMethod = 'partial-cash' | 'mobile-money' | 'insurance-tp' | 'waiver'

/**
 * Quick collection from the cash desk queue: full cash in one press; partial cash, mobile money,
 * insurance and waiver through the collect dialog (amount, and the reference the method needs).
 */
export function QuickCashPayButton({
  rt,
  session,
  invoiceId,
  invoiceNo,
  payer,
  insurerHint,
  balanceXof,
  onPaid,
}: {
  rt: AppRuntime
  session: Session
  invoiceId: string
  /** Who pays and which invoice, named in the collect dialog over a queue it hides. */
  invoiceNo: string
  payer: string
  /** The organisation the patient's coverage names, offered for a third-party settlement. */
  insurerHint?: string
  balanceXof: number
  onPaid: (invoiceId: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [panel, setPanel] = useState<PanelMethod | null>(null)
  const [amount, setAmount] = useState(balanceXof)
  const [reference, setReference] = useState('')
  const [operator, setOperator] = useState('')
  const [insurer, setInsurer] = useState('')

  useEffect(() => {
    if (panel) setAmount(balanceXof)
  }, [balanceXof, panel])

  if (!sessionCan(session, 'billing:manage') || balanceXof <= 0) return null

  function openPanel(method: PanelMethod) {
    setError(null)
    setPanel((current) => (current === method ? null : method))
    setAmount(balanceXof)
    setReference('')
    setOperator('')
    setInsurer(insurerHint ?? '')
  }

  async function payCashFull() {
    setBusy(true)
    setError(null)
    try {
      await recordFullCashPayment(rt.db, rt.repos, invoiceId, session.ctx)
      setPanel(null)
      onPaid(invoiceId)
    } catch {
      setError(S.billing.quickPayError)
    } finally {
      setBusy(false)
    }
  }

  async function payPanel(method: PaymentMethod) {
    const amountXof = Math.trunc(amount)
    if (amountXof <= 0 || amountXof > balanceXof) {
      setError(S.billing.quickPayAmountInvalid)
      return
    }
    // No default operator: a preselected one would be recorded whenever the cashier forgot to choose.
    if (method === 'mobile-money' && !operator) {
      setError(S.billing.operatorRequired)
      return
    }
    // A third-party share is a claim on someone: which organisation, or the claim cannot be made.
    if (method === 'insurance-tp' && !insurer.trim()) {
      setError(S.billing.insurerRequired)
      return
    }
    if (paymentMethodRequiresReference(method) && !reference.trim()) {
      setError(S.billing.quickPayRefRequired)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await recordPayment(
        rt.db,
        rt.repos,
        {
          invoiceId,
          method,
          amountXof,
          ...(reference.trim() ? { reference: reference.trim() } : {}),
          ...(method === 'mobile-money' ? { mobileMoneyOperator: operator } : {}),
          ...(method === 'insurance-tp' ? { insurer: insurer.trim() } : {}),
        },
        session.ctx,
      )
      setPanel(null)
      setReference('')
      onPaid(invoiceId)
    } catch {
      setError(S.billing.quickPayError)
    } finally {
      setBusy(false)
    }
  }

  const balanceLabel = formatXof(balanceXof)
  const close = () => {
    setPanel(null)
    setError(null)
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-1">
        {/* Full cash is the common act at the till: one press collects the whole balance. The other
            methods open the collect dialog, where amount and reference are typed. */}
        <Button isDisabled={busy} onPress={() => void payCashFull()}>
          <Banknote size={16} aria-hidden />
          {busy && !panel
            ? S.billing.savingPayment
            : fmt(S.billing.quickPayCash, { amount: balanceLabel })}
        </Button>
        <Button variant="quiet" isDisabled={busy} onPress={() => openPanel('partial-cash')}>
          <Coins size={16} aria-hidden /> {S.billing.quickPayPartial}
        </Button>
        <Button variant="quiet" isDisabled={busy} onPress={() => openPanel('mobile-money')}>
          <Smartphone size={16} aria-hidden /> {S.billing.methodMobileMoney}
        </Button>
        <Button variant="quiet" isDisabled={busy} onPress={() => openPanel('insurance-tp')}>
          <ShieldCheck size={16} aria-hidden /> {S.billing.quickPayMethodInsurance}
        </Button>
        <Button variant="quiet" isDisabled={busy} onPress={() => openPanel('waiver')}>
          <HandHeart size={16} aria-hidden /> {S.billing.quickPayMethodWaiver}
        </Button>
      </div>
      {error && !panel ? (
        <p className="text-sm text-alert" role="alert">
          {error}
        </p>
      ) : null}
      {panel ? (
        <ModalShell
          title={S.billing.recordPayment}
          description={`${payer} · ${fmt(S.billing.invoiceNo, { no: invoiceNo })}`}
          onClose={close}
        >
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault()
              void payPanel(METHOD_OF[panel])
            }}
          >
            <p className="text-sm">
              <span className="text-muted">{S.billing.method} : </span>
              <span className="font-semibold text-ink">{paymentMethodLabel(METHOD_OF[panel])}</span>
            </p>
            {panel === 'mobile-money' ? (
              <OperatorChoice operator={operator} onChange={setOperator} />
            ) : null}
            {panel === 'insurance-tp' ? (
              <Field
                label={S.billing.insurer}
                description={insurerHint ? S.billing.insurerHint : undefined}
                value={insurer}
                onChange={setInsurer}
                autoComplete="off"
              />
            ) : null}
            <NumberInput
              label={S.billing.amount}
              description={fmt(S.billing.quickPayBalanceHint, { balance: balanceLabel })}
              // Exact francs: a step above 1 made the field snap a typed 700 to 500 and 2 325 to
              // 2 500, and the till recorded the snapped amount.
              minValue={1}
              maxValue={balanceXof}
              step={1}
              value={amount}
              onChange={(v) => setAmount(Number.isFinite(v) ? Math.trunc(v) : 0)}
            />
            {panel !== 'partial-cash' ? (
              <Field
                label={panel === 'waiver' ? S.billing.quickPayWaiverMotif : S.billing.reference}
                description={
                  panel === 'insurance-tp'
                    ? S.billing.quickPayInsuranceRefHint
                    : panel === 'waiver'
                      ? S.billing.quickPayWaiverHint
                      : S.billing.referenceHint
                }
                value={reference}
                onChange={setReference}
                autoComplete="off"
              />
            ) : null}
            {error ? (
              <p className="text-sm text-alert" role="alert">
                {error}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button onPress={close}>{S.billing.cancel}</Button>
              <Button variant="primary" type="submit" isPending={busy}>
                <Banknote size={16} aria-hidden />
                {/* Nothing is cashed on a third-party share: the button says what is recorded. */}
                {busy
                  ? S.billing.savingPayment
                  : panel === 'insurance-tp'
                    ? S.billing.saveInsurerShare
                    : panel === 'waiver'
                      ? S.billing.saveWaiver
                      : S.billing.savePayment}
              </Button>
            </div>
          </form>
        </ModalShell>
      ) : null}
    </div>
  )
}

/** The journal method each dialog records: partial cash is cash. */
const METHOD_OF: Record<PanelMethod, PaymentMethod> = {
  'partial-cash': 'cash',
  'mobile-money': 'mobile-money',
  'insurance-tp': 'insurance-tp',
  waiver: 'waiver',
}
