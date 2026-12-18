import { formatMoney } from '@kenelafia/api-contract'
import { getIntlLocaleTag } from '@/i18n/locale'

/** Both CFA francs are written the way their users write them, not as `F CFA`. */
const CFA = new Set(['XOF', 'XAF'])

/** The currency on its own, for the label of a field that takes an amount (`FCFA`, `€`). */
export function currencySymbol(currency: string): string {
  if (CFA.has(currency)) return 'FCFA'
  const parts = new Intl.NumberFormat(getIntlLocaleTag(), {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
  }).formatToParts(0)
  return parts.find((part) => part.type === 'currency')?.value ?? currency
}

/**
 * An amount in the currency's smallest unit, for the reader: `12 500 FCFA`, `125,00 €`. Francs are
 * grouped with an ordinary space, the same in both languages and on paper.
 */
export function moneyText(amount: number, currency: string): string {
  if (!CFA.has(currency)) return formatMoney(amount, currency, getIntlLocaleTag())
  const raw = Math.abs(Math.trunc(amount)).toString()
  const groups: string[] = []
  for (let i = raw.length; i > 0; i -= 3) {
    groups.unshift(raw.slice(Math.max(0, i - 3), i))
  }
  return `${amount < 0 ? '-' : ''}${groups.join(' ')} FCFA`
}
