import { ALLERGEN_CATALOG } from '@kenelafia/domain/reference/allergyCatalog'
import type { AnswerDef } from './types'

/**
 * Cohort criteria as searchable `AnswerDef[]`; excludes `AUTRE` (free text, not a stable cohort code).
 * Domain catalog is SSOT; adapter lives here for the signed-form `AnswerDef` shape.
 */
export function allergenCriterionOptions(): AnswerDef[] {
  return ALLERGEN_CATALOG.filter((a) => a.code !== 'AUTRE').map((a) => ({
    code: a.code,
    frLabel: a.frLabel,
    keywords: a.keywords,
  }))
}
