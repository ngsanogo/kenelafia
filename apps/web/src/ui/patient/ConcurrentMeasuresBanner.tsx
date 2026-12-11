import { AlertTriangle } from 'lucide-react'
import { Alert } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { getConcept } from '@/clinical/registry'
import { conceptLabel } from '@/clinical/conceptNames'

/** Display label for a concurrent concept; falls back to the code when the pack has none. */
export function concurrentMeasureLabel(conceptCode: string): string {
  const concept = getConcept(conceptCode)
  return concept ? conceptLabel(concept) : conceptCode
}

/**
 * Two active values for the same measure on one visit — nothing chose between them yet. Shown on
 * the visit and on the chart summary so a silent pick of the last reading is never mistaken for a
 * single recorded fact.
 */
export function ConcurrentMeasuresBanner({
  conceptCodes,
  copy = 'encounter',
}: {
  conceptCodes: readonly string[]
  /** Visit wording vs chart-summary wording (same fact, different place). */
  copy?: 'encounter' | 'summary'
}) {
  if (conceptCodes.length === 0) return null
  const fields = conceptCodes.map(concurrentMeasureLabel).join(', ')
  const strings = copy === 'summary' ? S.summary : S.encounter
  return (
    <Alert tone="warn" role="status" icon={<AlertTriangle size={16} aria-hidden />}>
      <p className="font-semibold text-ink">{strings.concurrentMeasuresTitle}</p>
      <p className="mt-1 text-sm text-ink">{fmt(strings.concurrentMeasuresBody, { fields })}</p>
    </Alert>
  )
}
