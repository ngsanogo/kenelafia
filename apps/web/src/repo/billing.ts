/**
 * BILLING & CASH REGISTER repository — orchestrates the tariff catalog, invoice issuance
 * and cash register above the generic atomic repository (`repository.ts`).
 *
 * RBAC guards sit here, at the write points: issue, collect and void require `billing:manage`;
 * tariff edits require `billing:tariffs` (not the till's); payment reversal requires
 * `billing:reverse` (administrator only). Reads are open, guarded upstream by `billing:read`.
 *
 * This repository computes no executable insurer share: it records gross acts and actual payments.
 * Pure arithmetic lives in `domain/billing.ts`.
 */

export { CASH_QUEUE_CHANGED_EVENT } from './billing/events'
export {
  createTariff,
  updateTariff,
  deactivateTariff,
  listTariffs,
  seedDefaultTariffs,
} from './billing/tariffs'
export { createInvoice, voidInvoice } from './billing/invoices'
export {
  recordPayment,
  reversePayment,
  recordFullBalancePayment,
  recordFullCashPayment,
} from './billing/payments'
export {
  listInvoicePayments,
  listPaymentsForInvoices,
  listPatientInvoices,
  RECENT_INVOICE_LIMIT,
  listRecentInvoices,
  getInvoiceWithPayments,
} from './billing/reads'
export { getInvoiceForTill } from './billing/till'
export {
  type CashClosingDraft,
  isWorkstationCashDayClosed,
  prepareCashClosing,
  closeCashDay,
} from './billing/cashClosing'
export { loadFinancialReportSources, loadCoverageBordereauxSources } from './billing/reports'
