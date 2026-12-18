import {
  currencyDigits,
  formatMoney,
  toMajorUnits,
  toMinorUnits,
  type ModuleId,
  type SubscriptionState,
} from '@kenelafia/api-contract'
import { S, fmt } from '@/i18n'
import { getIntlLocaleTag } from '@/i18n/locale'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { parseTypedNumber } from '@/ui/common/typedNumber'

/** A price in the plan's minor units, for this screen's reader (`60 000 F CFA`). */
export function planPrice(amount: number, currency: string): string {
  return formatMoney(amount, currency, getIntlLocaleTag())
}

/** A stored price as the operator types it, in the currency's main unit (`25.5` for 2550 EUR cents). */
export function typedPrice(amount: number, currency: string): string {
  return String(toMajorUnits(amount, currency))
}

/**
 * What the operator typed, back to minor units; `null` when it is not a price.
 * Read like every other typed number: `60.000` on a French screen is sixty thousand, not sixty.
 */
export function readPrice(typed: string, currency: string): number | null {
  const written = parseTypedNumber(typed, currencyDigits(currency))
  if (written === undefined || written < 0) return null
  const amount = toMinorUnits(written, currency)
  return toMajorUnits(amount, currency) === written ? amount : null
}

/** An optional module by the name the console and Settings give it. */
export function moduleLabel(id: ModuleId): string {
  switch (id) {
    case 'record':
      return S.platform.console.moduleRecord
    case 'agenda':
      return S.platform.console.moduleAgenda
    case 'portal':
      return S.platform.console.modulePortal
    case 'prescription':
      return S.platform.console.modulePrescription
    case 'reports':
      return S.platform.console.moduleReports
    case 'billing':
      return S.platform.console.moduleBilling
    case 'pharmacy':
      return S.platform.console.modulePharmacy
    case 'imaging':
      return S.platform.console.moduleImaging
    case 'analytics':
      return S.platform.console.moduleAnalytics
    case 'research':
      return S.platform.console.moduleResearch
    default:
      return id
  }
}

/** Where a contract stands, in one line (`Payé jusqu’au 31 oct. 2027`). */
export function subscriptionStateLabel(state: SubscriptionState): string {
  switch (state.kind) {
    case 'paid':
      return fmt(S.platform.contract.statePaid, { date: formatRecordedDate(state.until) })
    case 'trial':
      return fmt(S.platform.contract.stateTrial, { date: formatRecordedDate(state.until) })
    case 'overdue':
      return fmt(S.platform.contract.stateOverdue, { date: formatRecordedDate(state.since) })
    case 'trial-ended':
      return fmt(S.platform.contract.stateTrialEnded, { date: formatRecordedDate(state.since) })
    case 'none':
      return S.platform.contract.stateNone
  }
}

/** A state that needs someone's attention: the operator's or the administrator's. */
export function subscriptionNeedsAttention(state: SubscriptionState): boolean {
  return state.kind === 'overdue' || state.kind === 'trial-ended'
}
