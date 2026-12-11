/**
 * Site tariff-grid presentation (pure). Section order follows a visit, not alphabetical category
 * sort from `listTariffs`.
 */
import type { Tariff, TariffCategory } from './entities'

/** Section order of the grid: the order of a visit, not the alphabet. */
export const TARIFF_CATEGORY_ORDER: readonly TariffCategory[] = [
  'consultation',
  'procedure',
  'investigation',
  'medication',
  'other',
]

export interface TariffSection {
  category: TariffCategory
  tariffs: Tariff[]
}

/**
 * Groups tariffs into `TARIFF_CATEGORY_ORDER` sections. Empty categories are dropped; unknown
 * categories still appear at the end (never hide a priced tariff).
 */
export function groupTariffsByCategory(tariffs: readonly Tariff[]): TariffSection[] {
  const byCategory = new Map<TariffCategory, Tariff[]>()
  for (const tariff of tariffs) {
    const bucket = byCategory.get(tariff.category)
    if (bucket) bucket.push(tariff)
    else byCategory.set(tariff.category, [tariff])
  }

  const sections: TariffSection[] = []
  for (const category of TARIFF_CATEGORY_ORDER) {
    const bucket = byCategory.get(category)
    if (bucket && bucket.length > 0) {
      sections.push({ category, tariffs: bucket })
      byCategory.delete(category)
    }
  }
  // Anything the order list does not know about — never dropped.
  for (const [category, bucket] of byCategory) {
    if (bucket.length > 0) sections.push({ category, tariffs: bucket })
  }
  return sections
}

/**
 * Is `code` already taken, ignoring case and surrounding spaces?
 * `createTariff` trims but does not reject duplicates — check here before write.
 */
export function isTariffCodeTaken(code: string, existing: readonly Tariff[]): boolean {
  const normalized = code.trim().toUpperCase()
  if (normalized === '') return false
  return existing.some((t) => t.code.trim().toUpperCase() === normalized)
}
