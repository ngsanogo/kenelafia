import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Alert, Button, FIELD_CLASS, Field } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { PaymentMethod } from '@kenelafia/domain/entities'
import { cashClosingHasVariance, cashClosingVarianceTotal } from '@kenelafia/domain/billing'
import { BillingError } from '@kenelafia/domain/errors'
import { closeCashDay, prepareCashClosing, type CashClosingDraft } from '@/repo/billing'
import { paymentMethodLabel } from './billingLabels'
import { userFacingError } from '@/ui/common/errorMessage'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import { clearableText } from '@/core/clearableField'
import { AmountInput, useMoney } from '@/ui/common/money'

/**
 * Daily cash closing: expected totals from this workstation's payment journal for the day, counted
 * amounts entered by the cashier, variance justified when the drawer differs. The count starts empty:
 * filled in with what is expected, it would record as counted a drawer nobody opened. Insurer shares
 * and waivers are shown apart and never counted: they are not in the drawer.
 */
export function CashClosingPanel({
  rt,
  session,
  onBack,
}: {
  rt: AppRuntime
  session: Session
  onBack: () => void
}) {
  const money = useMoney()
  const [draft, setDraft] = useState<CashClosingDraft | null>(null)
  const [counted, setCounted] = useState<Partial<Record<PaymentMethod, number>>>({})
  const [varianceReason, setVarianceReason] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const canManage = sessionCan(session, 'billing:manage')

  const load = useCallback(async () => {
    const next = await prepareCashClosing(rt.db, rt.repos)
    setDraft(next)
    // A closed day shows what the cashier counted, with its gap and reason.
    if (next.existing) {
      setVarianceReason(next.existing.varianceReason ?? '')
      setNotes(next.existing.notes ?? '')
    }
  }, [rt])

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        await load()
        if (alive) setError(null)
      } catch (e) {
        if (alive) {
          setDraft(null)
          setError(userFacingError(e))
        }
      }
    })()
    return () => {
      alive = false
    }
  }, [load])

  const alreadyClosed = draft?.existing != null
  const lines =
    draft?.existing?.counts ??
    (draft?.expected ?? []).map((line) => ({
      ...line,
      countedXof: counted[line.method] ?? Number.NaN,
    }))
  const countedLines = lines.filter((line) => !Number.isNaN(line.countedXof))
  const hasVariance = cashClosingHasVariance(countedLines)

  async function submit() {
    if (!draft || alreadyClosed || !canManage) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await closeCashDay(
        rt.db,
        rt.repos,
        {
          businessDate: draft.businessDate,
          counts: countedLines,
          varianceReason: hasVariance ? varianceReason : undefined,
          notes: clearableText(notes, undefined),
        },
        session.ctx,
      )
      setNotice(S.billing.closingDone)
      await load()
    } catch (e) {
      // A payment taken in another window since this one opened changes what is expected.
      if (e instanceof BillingError) await load()
      if (e instanceof BillingError && e.reason === 'closing-variance-unjustified') {
        setError(S.billing.closingVarianceRequired)
      } else if (e instanceof BillingError && e.reason === 'already-closed') {
        setError(S.billing.closingAlreadyDone)
      } else if (e instanceof BillingError && e.reason === 'invalid-count') {
        setError(S.billing.errAmount)
      } else {
        setError(userFacingError(e))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col items-start gap-3">
        <Button variant="quiet" onPress={onBack}>
          <ArrowLeft size={16} aria-hidden /> {S.common.back}
        </Button>
        <div>
          <h1 className="text-xl font-semibold text-ink">{S.billing.closingTitle}</h1>
          <p className="mt-1 text-sm text-muted">{S.billing.closingSubtitle}</p>
        </div>
      </header>

      {error ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}

      {draft == null && !error ? (
        <ListSkeleton rows={4} />
      ) : draft == null ? null : (
        <form
          className="flex max-w-3xl flex-col gap-6"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <p className="text-sm text-muted tabular-nums">
            {fmt(S.billing.closingMeta, {
              date: formatRecordedDay(`${draft.businessDate}T12:00:00.000Z`),
              series: draft.stationSeries,
              n: String(draft.payments.length),
            })}
          </p>

          {alreadyClosed ? <Alert tone="info">{S.billing.closingAlreadyDone}</Alert> : null}

          {/* One line per payment method: what the journal expects, what the drawer holds. */}
          <ul className="flex flex-col">
            {lines.map((line) => {
              const gap = line.countedXof - line.expectedXof
              return (
                <li key={line.method} className="flex flex-wrap items-end gap-x-6 gap-y-2 py-2">
                  <div className="min-w-0 flex-1 basis-48 self-center">
                    <p className="font-semibold break-words text-ink">
                      {paymentMethodLabel(line.method)}
                    </p>
                    <p className="text-sm text-muted tabular-nums">
                      {S.billing.closingExpected} : {money(line.expectedXof)}
                    </p>
                    {gap !== 0 && !Number.isNaN(gap) ? (
                      <p className="text-sm text-alert tabular-nums">
                        {fmt(S.billing.closingGap, { amount: money(gap) })}
                      </p>
                    ) : null}
                  </div>
                  <div className="w-48">
                    <AmountInput
                      label={S.billing.closingCounted}
                      value={line.countedXof}
                      isDisabled={alreadyClosed || !canManage || busy}
                      isRequired={!alreadyClosed}
                      onChange={(v) => setCounted((prev) => ({ ...prev, [line.method]: v }))}
                    />
                  </div>
                </li>
              )
            })}
          </ul>

          {/* Recorded today but never in the drawer: shown for the day's account, never counted. */}
          {draft.uncollected.length > 0 ? (
            <section className="flex flex-col gap-2">
              <h2 className="text-base font-semibold text-ink">{S.billing.closingUncollectedTitle}</h2>
              <p className="text-sm text-muted">{S.billing.closingUncollectedHint}</p>
              <dl className="flex flex-col">
                {draft.uncollected.map((line) => (
                  <div key={line.method} className="flex flex-wrap justify-between gap-x-6 py-1 text-sm">
                    <dt className="text-ink">
                      {line.method === 'insurance-tp'
                        ? S.billing.closingToRecover
                        : S.billing.closingWaived}
                    </dt>
                    <dd className="font-semibold tabular-nums text-ink">{money(line.amountXof)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}

          {hasVariance ? (
            <div className="flex flex-col gap-2">
              <label className="text-sm font-medium text-ink" htmlFor="cash-closing-variance">
                {S.billing.closingVarianceReason}
              </label>
              <p className="text-sm text-muted tabular-nums">
                {fmt(S.billing.closingVarianceHint, {
                  amount: money(cashClosingVarianceTotal(countedLines)),
                })}
              </p>
              <textarea
                id="cash-closing-variance"
                className={`${FIELD_CLASS} min-h-20`}
                value={varianceReason}
                disabled={alreadyClosed || !canManage || busy}
                onChange={(e) => setVarianceReason(e.target.value)}
                rows={3}
              />
            </div>
          ) : null}

          <Field
            label={S.billing.closingNotes}
            value={notes}
            isDisabled={alreadyClosed || !canManage || busy}
            onChange={setNotes}
          />

          {canManage && !alreadyClosed ? (
            <div>
              <Button type="submit" variant="primary" isPending={busy}>
                {S.billing.closingSubmit}
              </Button>
            </div>
          ) : null}
          {!canManage ? <p className="text-sm text-muted">{S.billing.readOnlyHint}</p> : null}
        </form>
      )}
    </div>
  )
}
