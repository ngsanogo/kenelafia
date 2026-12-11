/**
 * French labels for billing enumerations — SSOT for UI labels (payment methods, act categories,
 * settlement status). Pure (no React) → reusable and testable.
 */
import type { BadgeTone } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { Payment, PaymentMethod, TariffCategory } from '@kenelafia/domain/entities'
import {
  MOBILE_MONEY_OPERATORS,
  OTHER_MOBILE_MONEY_OPERATOR,
  type SettlementStatus,
} from '@kenelafia/domain/billing'

export function paymentMethodLabel(method: PaymentMethod): string {
  const map: Record<PaymentMethod, string> = {
    cash: S.billing.methodCash,
    'mobile-money': S.billing.methodMobileMoney,
    card: S.billing.methodCard,
    'bank-transfer': S.billing.methodBankTransfer,
    'insurance-tp': S.billing.methodInsuranceTp,
    waiver: S.billing.methodWaiver,
  }
  return map[method]
}

/** The operators the till offers, `other` last — the choices of the mobile money payment. */
export function mobileMoneyOperatorOptions(): { id: string; label: string }[] {
  return [
    ...MOBILE_MONEY_OPERATORS.map((o) => ({ id: o.id, label: o.name })),
    { id: OTHER_MOBILE_MONEY_OPERATOR, label: S.billing.operatorOther },
  ]
}

/** An operator id as the till reads it; an id this version does not know reads as itself. */
function mobileMoneyOperatorLabel(id: string): string {
  if (id === OTHER_MOBILE_MONEY_OPERATOR) return S.billing.operatorOther
  return MOBILE_MONEY_OPERATORS.find((o) => o.id === id)?.name ?? id
}

/**
 * How a payment's means reads on screen and on paper: the method, then the operator it went through
 * or the organisation that owes it.
 */
export function paymentMeansLabel(
  p: Pick<Payment, 'method' | 'mobileMoneyOperator' | 'insurer'>,
): string {
  const method = paymentMethodLabel(p.method)
  if (p.mobileMoneyOperator) return `${method} · ${mobileMoneyOperatorLabel(p.mobileMoneyOperator)}`
  if (p.insurer) return `${method} · ${p.insurer}`
  return method
}

export function tariffCategoryLabel(category: TariffCategory): string {
  const map: Record<TariffCategory, string> = {
    consultation: S.billing.catConsultation,
    procedure: S.billing.catProcedure,
    investigation: S.billing.catInvestigation,
    medication: S.billing.catMedication,
    other: S.billing.catOther,
  }
  return map[category]
}

export function settlementStatusLabel(status: SettlementStatus): string {
  const map: Record<SettlementStatus, string> = {
    unpaid: S.billing.statusUnpaid,
    partial: S.billing.statusPartial,
    paid: S.billing.statusPaid,
    overpaid: S.billing.statusOverpaid,
  }
  return map[status]
}

/**
 * Tone per settlement status — SSOT so the invoice list and the invoice detail agree on the colour
 * that repeats "still owed" (alert) vs "settled" (ok). Void is handled by callers (muted).
 */
export function settlementStatusTone(status: SettlementStatus): BadgeTone {
  const map: Record<SettlementStatus, BadgeTone> = {
    unpaid: 'error',
    partial: 'warn',
    paid: 'success',
    overpaid: 'warn',
  }
  return map[status]
}

/** Stable payment method order in selector (cash first = most common). */
export const PAYMENT_METHODS: readonly PaymentMethod[] = [
  'cash',
  'mobile-money',
  'insurance-tp',
  'waiver',
  'bank-transfer',
  'card',
]
