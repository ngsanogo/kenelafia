import type { Alert as ClinicalAlert } from '@/clinical/alerts'
import { S, fmt } from '@/i18n'

type AlertCopyKey = keyof typeof S.clinical.alerts

function isSpace(ch: string): boolean {
  return /\s/.test(ch)
}

function isWordChar(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch)
}

/** Drop a dash and everything from "à valider" / "to validate" after it. */
function stripDashValidate(source: string): string {
  const lower = source.toLowerCase()
  for (let at = 0; at < source.length; at++) {
    const marker = (['à valider', 'to validate'] as const).find((m) => {
      if (!lower.startsWith(m, at)) return false
      const after = at + m.length
      return after === source.length || !isWordChar(lower[after])
    })
    if (!marker) continue
    let i = at
    while (i > 0 && isSpace(source[i - 1])) i -= 1
    if (i === 0) continue
    const dash = source[i - 1]
    if (dash !== '—' && dash !== '–' && dash !== '-') continue
    i -= 1
    while (i > 0 && isSpace(source[i - 1])) i -= 1
    return source.slice(0, i)
  }
  return source
}

/** Drop ", à valider" and keep what follows. */
function stripCommaValidate(source: string): string {
  const lower = source.toLowerCase()
  let out = ''
  let i = 0
  while (i < source.length) {
    if (source[i] === ',') {
      let j = i + 1
      while (j < source.length && isSpace(source[j])) j += 1
      if (lower.startsWith('à valider', j)) {
        const after = j + 'à valider'.length
        if (after === source.length || !isWordChar(lower[after])) {
          i = after
          continue
        }
      }
    }
    out += source[i]
    i += 1
  }
  return out
}

/** Drop "(à valider)", including the space before it. */
function stripParenValidate(source: string): string {
  const lower = source.toLowerCase()
  let out = ''
  let i = 0
  while (i < source.length) {
    let start = i
    while (start < source.length && isSpace(source[start])) start += 1
    if (source[start] === '(' && lower.startsWith('à valider)', start + 1)) {
      i = start + 1 + 'à valider)'.length
      continue
    }
    out += source[i]
    i += 1
  }
  return out
}

/** Strip clinician-facing "to validate" suffixes from pack provenance before display. */
function displayAlertSource(source: string): string {
  return stripParenValidate(stripCommaValidate(stripDashValidate(source))).trim()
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
