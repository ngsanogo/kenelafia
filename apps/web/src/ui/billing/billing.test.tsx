// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { CoverageEstimatePanel } from './CoverageEstimatePanel'
import { BillingReceipt } from './BillingReceipt'
import { paymentMethodLabel, settlementStatusLabel, settlementStatusTone } from './billingLabels'
import { S } from '@/i18n'
import { inFrancs } from '@/ui/common/inFrancs'
import { estimateCoverageSplit } from '@kenelafia/domain/billing'
import type { Invoice, Patient, Payment } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'

afterEach(cleanup)

const site = { name: 'CSCOM Test', city: 'Kati' } as unknown as SiteSingleton

describe('CoverageEstimatePanel', () => {
  it('ALWAYS shows the non-contractual disclaimer (boundary 1.12)', () => {
    const estimate = estimateCoverageSplit(10000, { type: 'amo', payer: 'CANAM', ratePercent: 80 })
    render(<CoverageEstimatePanel estimate={estimate} coverage={{ type: 'amo', ratePercent: 80 }} />)
    // The "non contractuelle" disclaimer must stay visible, never hidden away.
    expect(screen.getByText(/non contractuelle/i)).toBeInTheDocument()
    // Estimated split shown (covered share / patient's remainder).
    expect(screen.getByText(inFrancs(8000))).toBeInTheDocument()
    expect(screen.getByText(inFrancs(2000))).toBeInTheDocument()
  })

  it('self-pay → "no coverage" wording (no insurer amounts)', () => {
    const estimate = estimateCoverageSplit(5000, { type: 'self-pay' })
    render(<CoverageEstimatePanel estimate={estimate} coverage={{ type: 'self-pay' }} />)
    expect(screen.getByText(/payant direct/i)).toBeInTheDocument()
  })
})

describe('BillingReceipt', () => {
  const patient = { family: 'Traoré', given: ['Awa'] } as unknown as Patient
  const invoice = {
    id: 'inv-1',
    kind: 'Invoice',
    readableId: 'F-26-0001',
    patientId: 'p1',
    currency: 'XOF',
    status: 'issued',
    issuedAt: '2026-07-13T10:00:00.000Z',
    lines: [
      { label: 'Consultation', category: 'consultation', unitPriceXof: 2000, quantity: 1 },
      { label: 'Pansement', category: 'procedure', unitPriceXof: 1000, quantity: 2 },
    ],
  } as unknown as Invoice
  const payments = [
    {
      id: 'pay-1',
      kind: 'Payment',
      invoiceId: 'inv-1',
      patientId: 'p1',
      method: 'cash',
      direction: 'in',
      amountXof: 3000,
      receivedAt: '2026-07-13T10:05:00.000Z',
    },
  ] as unknown as Payment[]

  it('sums up the total billed, the amount collected and the outstanding balance', () => {
    render(
      <BillingReceipt
        site={site}
        invoice={invoice}
        payments={payments}
        patient={patient}
        onClose={() => {}}
      />,
    )
    expect(screen.getByText(/F-26-0001/)).toBeInTheDocument()
    // Gross = 2000 + 2×1000 = 4000 (unique); collected = 3000; outstanding = 1000 (which is also a
    // line's unit price → several occurrences, so we assert presence via getAllByText).
    expect(screen.getByText(inFrancs(4000))).toBeInTheDocument()
    expect(screen.getAllByText(inFrancs(3000)).length).toBeGreaterThan(0)
    expect(screen.getAllByText(inFrancs(1000)).length).toBeGreaterThan(0)
    expect(screen.getByText(/Traoré/)).toBeInTheDocument()
  })

  it('prints on A5 paper — the till receipt is not a clinical A4 sheet (CAI-04)', () => {
    const { container } = render(
      <BillingReceipt
        site={site}
        invoice={invoice}
        payments={payments}
        patient={patient}
        onClose={() => {}}
      />,
    )
    const root = container.querySelector('.printable')
    expect(root).toHaveAttribute('data-page-size', 'A5')
    expect(root?.className).toMatch(/printable--a5/)
  })
})

describe('billingLabels', () => {
  it('maps payment methods and settlement statuses to their FR labels', () => {
    expect(paymentMethodLabel('mobile-money')).toMatch(/mobile/i)
    expect(paymentMethodLabel('waiver')).toMatch(/gratuité|prise en charge/i)
    // Pin WHICH label each settlement status maps to, not merely that some non-empty string comes
    // back: a swapped entry (paid → "À régler") would leave a paid invoice reading as unpaid at the
    // cash desk with a truthiness-only check staying green. Assert against the i18n keys (SSOT), like
    // the settlementStatusTone block below — no hardcoded French, and each status is distinct.
    expect(settlementStatusLabel('unpaid')).toBe(S.billing.statusUnpaid)
    expect(settlementStatusLabel('partial')).toBe(S.billing.statusPartial)
    expect(settlementStatusLabel('paid')).toBe(S.billing.statusPaid)
    expect(settlementStatusLabel('overpaid')).toBe(S.billing.statusOverpaid)
  })

  it('tones settlement statuses so "still owed" reads red and "settled" reads teal', () => {
    // The badge colour is the at-a-glance signal at the cash desk — an inverted map (paid shown as
    // "owed") would be a real, silent UX bug. Pin the semantics, not just truthiness.
    expect(settlementStatusTone('unpaid')).toBe('error')
    expect(settlementStatusTone('partial')).toBe('warn')
    expect(settlementStatusTone('paid')).toBe('success')
    expect(settlementStatusTone('overpaid')).toBe('warn')
  })
})
