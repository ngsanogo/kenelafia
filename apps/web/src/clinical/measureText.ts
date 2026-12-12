import { S, fmt } from '@/i18n'
import { getIntlLocaleTag } from '@/i18n/locale'

/** A number of the chart in the reader's notation (37,5), every decimal kept. */
export function measureText(value: number): string {
  return new Intl.NumberFormat(getIntlLocaleTag(), {
    useGrouping: false,
    maximumFractionDigits: 20,
  }).format(value)
}

/** "32 SA + 4 j" */
export function gestationalAgeLabel(totalDays: number): string {
  return fmt(S.pregnancy.gestationalAgeShort, {
    weeks: Math.floor(totalDays / 7),
    days: totalDays % 7,
  })
}

/** "32 SA": the completed weeks alone, where a column has no room for the days. */
export function gestationalWeeksLabel(totalDays: number): string {
  return fmt(S.pregnancy.gestationalWeeksShort, { weeks: Math.floor(totalDays / 7) })
}
