import { PrintDocument } from '@/reports/PrintDocument'
import { S, fmt } from '@/i18n'
import { formatRecordedDateTime } from '@/ui/agenda/agendaFormat'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { Invoice, Patient, Payment } from '@kenelafia/domain/entities'
import { invoiceGrossXof, invoiceBalanceXof, lineTotalXof, settledXof } from '@kenelafia/domain/billing'
import { paymentMeansLabel } from './billingLabels'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { useAmountLabel, useMoney } from '@/ui/common/money'

/**
 * Printable A5 receipt — reuses the `PrintDocument` shell (facility name, address and phone in its
 * header, print button, browser "Save as PDF") with half-page paper. Summarizes billed acts and the
 * payments that stand, each with its receipt number, the time it was taken and who took it. Whole
 * FCFA amounts. Clinical documents stay A4.
 *
 * A reversal is the journal's correction of a till error, not something the patient paid: the paper
 * shows neither the reversal nor the payment it cancelled, and the totals are the journal's net.
 */
export function BillingReceipt({
  site,
  invoice,
  payments,
  patient,
  onClose,
}: {
  site: SiteSingleton
  /** As the till reads it (`getInvoiceForTill`): lines already neutralised for a sensitive visit. */
  invoice: Invoice
  payments: readonly Payment[]
  patient?: Patient
  onClose: () => void
}) {
  const money = useMoney()
  const amountLabel = useAmountLabel()
  const lines = invoice.lines
  const gross = invoiceGrossXof(lines)
  const settled = settledXof(payments)
  const balance = invoiceBalanceXof(lines, payments)
  const reversed = new Set(payments.filter((p) => p.direction === 'reversal').map((p) => p.reversalOf))
  const standing = payments.filter((p) => p.direction === 'in' && !reversed.has(p.id))

  return (
    <PrintDocument
      site={site}
      title={`${S.billing.receiptTitle} — ${fmt(S.billing.invoiceNo, { no: invoice.readableId })}`}
      generatedAt={invoice.issuedAt}
      onClose={onClose}
      pageSize="A5"
      productLine={false}
    >
      <p className="mb-4 text-sm">
        <span className="text-[#5c635e]">{S.billing.receiptFor} : </span>
        <span className="font-medium">{patient ? formatPatientName(patient) : invoice.patientId}</span>
      </p>

      <h2 className="mb-2 text-sm font-semibold text-[#5c635e]">{S.billing.receiptItems}</h2>
      <table className="mb-4 w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-[#d3d6cf] text-left text-xs text-[#868d88]">
            <th className="py-1">{S.billing.lineLabel}</th>
            <th className="py-1 text-right">{S.billing.lineQty}</th>
            <th className="py-1 text-right">{amountLabel(S.billing.lineUnitPrice)}</th>
            <th className="py-1 text-right">{S.billing.lineTotal}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line, i) => (
            <tr key={i} className="border-b border-[#eceee9]">
              <td className="py-1">{line.label}</td>
              <td className="py-1 text-right tabular-nums">{line.quantity}</td>
              <td className="py-1 text-right tabular-nums">{money(line.unitPriceXof)}</td>
              <td className="py-1 text-right tabular-nums">{money(lineTotalXof(line))}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <dl className="ml-auto max-w-xs text-sm">
        <div className="flex justify-between py-1">
          <dt className="text-[#5c635e]">{S.billing.receiptTotalDue}</dt>
          <dd className="font-medium tabular-nums">{money(gross)}</dd>
        </div>
        <div className="flex justify-between py-1">
          <dt className="text-[#5c635e]">{S.billing.receiptTotalPaid}</dt>
          <dd className="font-medium tabular-nums">{money(settled)}</dd>
        </div>
        {/* Never a negative "still owed" on paper: money taken beyond the bill is an overpayment. */}
        <div className="flex justify-between border-t border-[#d3d6cf] py-1 text-base font-semibold">
          <dt>{balance < 0 ? S.billing.statusOverpaid : S.billing.receiptBalance}</dt>
          <dd className="tabular-nums">{money(Math.abs(balance))}</dd>
        </div>
      </dl>

      {standing.length > 0 ? (
        <div className="mt-4">
          <h2 className="mb-2 text-sm font-semibold text-[#5c635e]">{S.billing.payments}</h2>
          <ul className="text-sm">
            {standing.map((p) => (
              <li key={p.id} className="border-b border-[#eceee9] py-1">
                <div className="flex justify-between gap-2">
                  <span>
                    {/* The receipt number first: it is what the cashier and the patient quote. */}
                    {fmt(S.billing.receiptNo, { no: p.receiptNo })} ·{' '}
                    {formatRecordedDateTime(p.receivedAt)} · {paymentMeansLabel(p)}
                    {p.reference ? ` · ${p.reference}` : ''}
                  </span>
                  <span className="tabular-nums">{money(p.amountXof)}</span>
                </div>
                {p.cashierName ? (
                  <p className="text-xs text-[#5c635e]">
                    {fmt(S.billing.receiptCashier, { name: p.cashierName })}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="mt-6 text-center text-sm text-[#5c635e]">{S.billing.receiptThanks}</p>
    </PrintDocument>
  )
}
