import { getIntlLocaleTag } from '@/i18n'

/**
 * A number as a person types it. A keypad gives a dot where French writes a comma, and the browser's
 * own language says nothing about the language of the screen: both marks are read as the decimal one.
 * What could be read two ways, or not at all, is not read: a guess here is a wrong value in a chart.
 */

/** The mark the language of the interface writes before the decimals, or between the thousands. */
function markOf(type: 'decimal' | 'group'): string | undefined {
  const parts = new Intl.NumberFormat(getIntlLocaleTag()).formatToParts(12_345.5)
  return parts.find((part) => part.type === type)?.value
}

/** Thousands in groups of three: `2 325` once the spaces are gone, `2.325.000`, `2,325`. */
const GROUPED = /^\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*$/

/**
 * The number typed, or `undefined` when the text is not one, is ambiguous, or holds more decimals
 * than the field takes (`decimals`, none by default). Never rounds.
 */
export function parseTypedNumber(text: string, decimals = 0): number | undefined {
  const compact = text.replace(/[\s'’]/g, '').replace(/^[−–]/, '-')
  const signed = /^([+-]?)([\d.,]+)$/.exec(compact)
  if (!signed || !/\d/.test(signed[2])) return undefined
  const digits = signed[2]
  const at = Math.max(digits.lastIndexOf('.'), digits.lastIndexOf(','))
  const read = (whole: string, rest = '') => Number(`${signed[1]}${whole || '0'}.${rest || '0'}`)
  if (at < 0) return read(digits)

  const mark = digits[at]
  const whole = digits.slice(0, at)
  const rest = digits.slice(at + 1)
  // `2.325,50`: the last mark is the decimal one, the other one groups the thousands.
  if (/[.,]/.test(whole)) {
    if (GROUPED.test(digits)) return read(digits.replace(/[.,]/g, ''))
    return !whole.includes(mark) && GROUPED.test(whole) && rest.length <= decimals
      ? read(whole.replace(/[.,]/g, ''), rest)
      : undefined
  }
  // `150.000` on a French screen may be a hundred and fifty, or a hundred and fifty thousand. It is
  // the thousands where the field holds whole numbers, or where this language writes them so.
  if (GROUPED.test(digits) && mark !== markOf('decimal') && !whole.startsWith('0')) {
    const thousands = decimals === 0 || (decimals < 3 && mark === markOf('group'))
    return thousands ? read(whole + rest) : undefined
  }
  return rest.length <= decimals ? read(whole, rest) : undefined
}

/**
 * The same number written back in the field, every decimal kept; nothing for no number. An amount
 * sets its thousands apart and always shows the decimals of its currency (`26,50`).
 */
export function formatTypedNumber(value: number, grouping = false, shown = 0): string {
  if (!Number.isFinite(value)) return ''
  return new Intl.NumberFormat(getIntlLocaleTag(), {
    useGrouping: grouping,
    minimumFractionDigits: shown,
    maximumFractionDigits: 20,
  }).format(value)
}

/** Marks a field whose text was not taken as a number (`useTypedNumber`). */
export const UNREAD_NUMBER = 'data-unread-number'

/**
 * For a save that is not a `<form>` submit, which the browser stops by itself: puts the focus on the
 * first number that could not be read, and says whether there was one.
 */
export function focusUnreadNumber(within: ParentNode | null): boolean {
  const field = within?.querySelector<HTMLInputElement>(`input[${UNREAD_NUMBER}]`)
  field?.focus()
  return field != null
}

/**
 * A latitude or a longitude. Both marks are the decimal one: `12.639` and `12,639` are the same
 * point. The grouped-number reader refuses `12.639` on a French screen, where it could be twelve
 * thousand — a coordinate never is.
 */
export function parseCoordinate(text: string): number | undefined {
  const compact = text
    .trim()
    .replace(/[\s'’]/g, '')
    .replace(',', '.')
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(compact)) return undefined
  const n = Number(compact)
  return Number.isFinite(n) ? n : undefined
}
