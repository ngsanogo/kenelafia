/**
 * Semicolon CSV for cash-desk exports. Spreadsheets in comma-decimal locales split wrong on `,`.
 * Text cells are formula-injection guarded (leading `= + - @` / tab / CR → prefix `'`); numbers
 * stay bare so accountants can sum reversals.
 */
const CSV_SEPARATOR = ';'

const FORMULA_LEAD = /^[=+\-@\t\r]/
const NEEDS_QUOTES = /[";\n\r]/

/** One cell. A number takes a decimal comma; a string is guarded, then quoted when it must be. */
export function csvCell(value: string | number): string {
  if (typeof value === 'number') return String(value).replace('.', ',')
  const guarded = FORMULA_LEAD.test(value) ? `'${value}` : value
  return NEEDS_QUOTES.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded
}

/** The heading of a column of amounts, which names their currency: `amountXof`, `amountEur`. */
export function csvAmountHeading(name: string, currency: string): string {
  return `${name}${currency[0]}${currency.slice(1).toLowerCase()}`
}

/** One row, separated by {@link CSV_SEPARATOR}. */
export function csvRow(cells: readonly (string | number)[]): string {
  return cells.map(csvCell).join(CSV_SEPARATOR)
}
