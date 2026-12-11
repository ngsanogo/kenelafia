import type { FormItem } from '@kenelafia/domain/forms'
import { getConcept } from '@/clinical/registry'
import { conceptLabel } from '@/clinical/conceptNames'

/** The name a question has on screen, wherever it is named: above its input or in a message. */
export function fieldLabel(item: FormItem): string {
  const concept = item.conceptCode ? getConcept(item.conceptCode) : undefined
  return item.text ?? (concept ? conceptLabel(concept) : item.linkId)
}
