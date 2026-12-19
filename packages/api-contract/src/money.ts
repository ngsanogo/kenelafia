/**
 * Amounts of money. Everything stores and sends an integer number of the currency's smallest unit
 * (2 500 is 2 500 francs, or 25 euros): no float ever holds money. These functions are the only
 * place where that unit becomes the number a person reads or types.
 */

/** The currency of a facility whose settings name none: the only one before they could. */
export const DEFAULT_CURRENCY = 'XOF'

/**
 * Currencies written without decimals, and with three; the others have two. These are the decimals
 * people use, which for a few currencies are fewer than ISO 4217 allows. Written here rather than
 * asked of the browser: a stored 2 500 must not change value with the locale data of the machine
 * that reads it. An entry never changes once a facility counts in that currency.
 */
const NO_DECIMALS = new Set(
  (
    'AFN ALL BIF CLP COP DJF GNF HUF IDR IQD IRR ISK JPY KMF KPW KRW LAK LBP MGA MMK ' +
    'PKR PYG RWF SLL SOS SYP UGX UYI VND VUV XAF XOF XPF YER'
  ).split(' '),
)
const THREE_DECIMALS = new Set(['BHD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'])

/** How many decimals a currency's smallest unit has: 0 for XOF, 2 for EUR, 3 for TND. */
export function currencyDigits(currency: string): number {
  if (NO_DECIMALS.has(currency)) return 0
  return THREE_DECIMALS.has(currency) ? 3 : 2
}

/** A currency a facility may count in: an ISO 4217 code this runtime can name. */
export function isCurrency(raw: unknown): raw is string {
  return typeof raw === 'string' && Intl.supportedValuesOf('currency').includes(raw)
}

/** An amount in smallest units, as the number a person writes: `2550` in EUR is `25.5`. */
export function toMajorUnits(amount: number, currency: string): number {
  return amount / 10 ** currencyDigits(currency)
}

/** The number a person wrote, in smallest units, rounded to one: `25.5` in EUR is `2550`. */
export function toMinorUnits(written: number, currency: string): number {
  return Math.round(written * 10 ** currencyDigits(currency))
}

/** Both CFA francs are written the way their users write them, not as Intl's `F CFA`. */
const CFA = new Set(['XOF', 'XAF'])

/** An amount in smallest units, written for a reader of `locale` (`25 000 FCFA`, `25,00 €`). */
export function formatMoney(amount: number, currency: string, locale: string): string {
  if (CFA.has(currency)) {
    const digits = Math.abs(Math.trunc(amount)).toString()
    let grouped = ''
    for (let i = 0; i < digits.length; i++) {
      if (i > 0 && (digits.length - i) % 3 === 0) grouped += ' '
      grouped += digits[i]
    }
    return `${amount < 0 ? '-' : ''}${grouped} FCFA`
  }
  const digits = currencyDigits(currency)
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(toMajorUnits(amount, currency))
}
