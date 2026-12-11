import { describe, expect, it } from 'vitest'
import type { SiteSummary } from '@kenelafia/api-contract'
import { filterSites, NO_SITE_FILTER } from './siteFilter'

function site(siteId: string, over: Partial<SiteSummary> = {}): SiteSummary {
  return {
    siteId,
    name: 'Cabinet',
    codePrefix: 'CAB',
    status: 'active',
    verified: false,
    verificationDocumentsReady: 0,
    createdAt: '2026-10-01T08:00:00.000Z',
    deviceCount: 1,
    bootstrapActivated: true,
    entitlements: [],
    city: '',
    adminUsername: null,
    subscription: {
      planId: null,
      trialEndsOn: null,
      paidUntil: null,
      billingContact: { name: '', phone: '', email: '' },
    },
    smsBalance: 0,
    ...over,
  }
}

const contract = (planId: string | null) => ({
  planId,
  trialEndsOn: null,
  paidUntil: null,
  billingContact: { name: '', phone: '', email: '' },
})

const sites = [
  site('s-1', { name: 'Clinique du Fleuve', city: 'Ségou', codePrefix: 'CDF', verified: true }),
  site('s-2', {
    name: 'Cabinet Horizon',
    city: 'Bamako',
    status: 'suspended',
    subscription: contract('cabinet'),
  }),
  site('demo-cdb', {
    name: 'Centre de santé Kalaban',
    city: 'Bamako',
    subscription: contract('centre'),
  }),
]
const ids = (list: SiteSummary[]) => list.map((s) => s.siteId)

describe('filterSites', () => {
  it('keeps every facility when nothing is asked', () => {
    expect(ids(filterSites(sites, NO_SITE_FILTER))).toEqual(['s-1', 's-2', 'demo-cdb'])
  })

  it('finds a facility by its name, city, prefix or id, accents and case aside', () => {
    expect(ids(filterSites(sites, { ...NO_SITE_FILTER, query: 'segou' }))).toEqual(['s-1'])
    expect(ids(filterSites(sites, { ...NO_SITE_FILTER, query: 'HORIZON' }))).toEqual(['s-2'])
    expect(ids(filterSites(sites, { ...NO_SITE_FILTER, query: 'cdf' }))).toEqual(['s-1'])
    expect(ids(filterSites(sites, { ...NO_SITE_FILTER, query: 'demo-cdb' }))).toEqual(['demo-cdb'])
    expect(ids(filterSites(sites, { ...NO_SITE_FILTER, query: 'santé bamako' }))).toEqual(['demo-cdb'])
    expect(ids(filterSites(sites, { ...NO_SITE_FILTER, query: 'Dakar' }))).toEqual([])
  })

  it('narrows by status, verification and offer', () => {
    expect(ids(filterSites(sites, { ...NO_SITE_FILTER, status: 'suspended' }))).toEqual(['s-2'])
    expect(ids(filterSites(sites, { ...NO_SITE_FILTER, status: 'active' }))).toEqual(['s-1', 'demo-cdb'])
    expect(ids(filterSites(sites, { ...NO_SITE_FILTER, verification: 'verified' }))).toEqual(['s-1'])
    expect(ids(filterSites(sites, { ...NO_SITE_FILTER, verification: 'unverified' }))).toEqual([
      's-2',
      'demo-cdb',
    ])
    expect(ids(filterSites(sites, { ...NO_SITE_FILTER, plan: 'cabinet' }))).toEqual(['s-2'])
    expect(ids(filterSites(sites, { ...NO_SITE_FILTER, plan: 'none' }))).toEqual(['s-1'])
    expect(ids(filterSites(sites, { ...NO_SITE_FILTER, plan: 'cabinet', query: 'kalaban' }))).toEqual([])
  })
})
