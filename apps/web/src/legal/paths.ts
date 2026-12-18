/** Public legal page paths (`/legal` …) shared by patient bundle and clinical shell footer. */

import { stripTrailingSlashes } from '@/app/stripTrailingSlashes'

export const LEGAL_DOCS = ['mentions', 'confidentialite', 'cookies', 'cgu'] as const
export type LegalDoc = (typeof LEGAL_DOCS)[number]

export function isLegalDoc(value: string): value is LegalDoc {
  return (LEGAL_DOCS as readonly string[]).includes(value)
}

/** Address of the legal index, or of one document. */
export function legalPath(doc?: LegalDoc): string {
  return doc ? `/legal/${doc}` : '/legal'
}

/**
 * Which legal document an address names. `index` for `/legal`; `null` when the path is not a
 * legal page (including an unknown slug under `/legal/…`).
 */
export function legalDocFromPath(pathname: string): LegalDoc | 'index' | null {
  const trimmed = stripTrailingSlashes(pathname)
  if (trimmed === '/legal') return 'index'
  const match = /^\/legal\/([^/]+)$/.exec(trimmed)
  if (!match) return null
  const slug = match[1] ?? ''
  return isLegalDoc(slug) ? slug : null
}
