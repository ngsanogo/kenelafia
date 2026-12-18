import type { Alert as ClinicalAlert } from '@/clinical/alerts'
import { S, fmt } from '@/i18n'

type AlertCopyKey = keyof typeof S.clinical.alerts

/** Case-insensitive index of `needle` in `haystack`, or -1. */
function indexIgnoreCase(haystack: string, needle: string): number {
  return haystack.toLowerCase().indexOf(needle.toLowerCase())
}

/** Strip clinician-facing "to validate" suffixes from pack provenance before display. */
function displayAlertSource(source: string): string {
  let text = source
  for (const marker of [
    '— à valider',
    '– à valider',
    '- à valider',
    '— to validate',
    '– to validate',
    '- to validate',
  ]) {
    const at = indexIgnoreCase(text, marker)
    if (at >= 0) {
      // Include any spaces just before the dash.
      let start = at
      while (start > 0 && text[start - 1] === ' ') start -= 1
      text = text.slice(0, start)
      break
    }
  }
  const comma = indexIgnoreCase(text, ', à valider')
  if (comma >= 0) text = text.slice(0, comma)
  const paren = indexIgnoreCase(text, '(à valider)')
  if (paren >= 0) {
    let start = paren
    while (start > 0 && text[start - 1] === ' ') start -= 1
    text = text.slice(0, start)
  }
  return text.trim()
}

export function resolveAlertMessage(a: ClinicalAlert): string {
  if (a.messageKey) {
    const template = S.clinical.alerts[a.messageKey as AlertCopyKey]
    if (typeof template === 'string') {
      return a.messageParams ? fmt(template, a.messageParams) : template
    }
  }
  return a.message ?? ''
}

export function resolveAlertSource(a: ClinicalAlert): string | undefined {
  if (a.sourceKey) {
    const text = S.clinical.alerts[a.sourceKey as AlertCopyKey]
    if (typeof text === 'string') return displayAlertSource(text)
  }
  return a.source ? displayAlertSource(a.source) : undefined
}
