import { useEffect } from 'react'
import { S } from '@/i18n'

/** `Agenda · Cabinet Nord · Kéné Lafia` — the parts that exist, most specific first. */
export function documentTitle(...parts: readonly (string | null | undefined)[]): string {
  return [...parts, S.app.name].filter((part): part is string => Boolean(part?.trim())).join(' · ')
}

/**
 * Names the browser tab after the page on screen: a front desk with the agenda open in one tab and
 * a chart in another can tell them apart, and the patient booking page does not look like the staff
 * app in the patient's own browser history.
 */
export function useDocumentTitle(...parts: readonly (string | null | undefined)[]): void {
  const title = documentTitle(...parts)
  useEffect(() => {
    document.title = title
  }, [title])
}
