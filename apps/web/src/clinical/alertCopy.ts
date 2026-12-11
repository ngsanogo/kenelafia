import type { Alert as ClinicalAlert } from '@/clinical/alerts'
import { S, fmt } from '@/i18n'

type AlertCopyKey = keyof typeof S.clinical.alerts

/** Strip clinician-facing "to validate" suffixes from pack provenance before display. */
function displayAlertSource(source: string): string {
  return source
    .replace(/\s*[—–-]\s*(à valider|to validate)\b.*$/i, '')
    .replace(/,\s*à valider\b/gi, '')
    .replace(/\s*\(à valider\)/gi, '')
    .trim()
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
