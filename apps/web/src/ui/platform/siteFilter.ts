import type { SiteSummary } from '@kenelafia/api-contract'

/**
 * The console's view of its facilities: a text search over what an operator knows a
 * facility by — its name, city, record prefix or id — narrowed by status, verification and offer.
 * Pure, so the rule is tested without a screen.
 */
export interface SiteFilter {
  query: string
  status: 'all' | 'active' | 'suspended'
  verification: 'all' | 'verified' | 'unverified'
  /** A plan id, `'none'` for facilities without a contract, or `'all'`. */
  plan: string
}

export const NO_SITE_FILTER: SiteFilter = { query: '', status: 'all', verification: 'all', plan: 'all' }

/** Lower case, accents off: « Ségou » is found by "segou", « CLINIQUE » by "clinique". */
function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
}

export function filterSites(sites: readonly SiteSummary[], filter: SiteFilter): SiteSummary[] {
  const words = fold(filter.query).split(/\s+/).filter(Boolean)
  return sites.filter((site) => {
    if (filter.status !== 'all' && site.status !== filter.status) return false
    if (filter.verification === 'verified' && !site.verified) return false
    if (filter.verification === 'unverified' && site.verified) return false
    const planId = site.subscription.planId
    if (filter.plan === 'none' && planId !== null) return false
    if (filter.plan !== 'all' && filter.plan !== 'none' && planId !== filter.plan) return false
    const haystack = fold([site.name, site.city, site.codePrefix, site.siteId].join(' '))
    return words.every((word) => haystack.includes(word))
  })
}
