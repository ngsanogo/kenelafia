// @vitest-environment jsdom
/**
 * Subscription panel: contract as the server returns it; overdue or over-limit is a note, never a
 * lock. Server faked via `fetch`; clock pinned.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { FacilitySubscriptionResponse } from '@kenelafia/api-contract'
import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { SubscriptionPanel } from './SubscriptionPanel'

const T = S.settings.subscription

function subscription(over: Partial<FacilitySubscriptionResponse> = {}): FacilitySubscriptionResponse {
  return {
    plan: {
      id: 'centre-de-sante',
      name: 'Centre de santé',
      tagline: 'Jusqu’à dix soignants',
      currency: 'XOF',
      monthlyPrice: 60_000,
      yearlyPrice: 600_000,
      maxPractitioners: 10,
      smsPerMonth: 500,
      modules: ['pharmacy', 'analytics'],
      highlighted: true,
    },
    trialEndsOn: null,
    paidUntil: '2027-10-31',
    billingContact: { name: 'Awa Diallo', phone: '+223 00 70 00 00', email: 'compta@example.org' },
    smsBalance: 120,
    clinicians: { active: 3, limit: 10 },
    serverTime: '2026-10-14T10:00:00.000Z',
    ...over,
  }
}

function serve(body: FacilitySubscriptionResponse | null, status = 200) {
  const fetchMock = vi.fn(async (url: string) => {
    expect(new URL(url, 'http://server').pathname).toBe('/api/v1/facility/subscription')
    return body
      ? new Response(JSON.stringify(body), { status })
      : new Response(JSON.stringify({ code: 'request_failed' }), { status })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-14T10:00:00'))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete (globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__
})

describe('Settings → subscription', () => {
  it('shows the offer, its term, the clinician accounts against the limit, the credit and the contact', async () => {
    serve(subscription())
    render(<SubscriptionPanel siteId="site-1" />)

    expect(await screen.findByText('Centre de santé')).toBeInTheDocument()
    expect(screen.getByText(/60\s?000/).textContent).toContain(fmt(T.perMonth, { price: '' }).trim())
    expect(
      screen.getByText(fmt(S.platform.contract.statePaid, { date: formatRecordedDate('2027-10-31') })),
    ).toBeInTheDocument()
    expect(screen.getByText(fmt(T.cliniciansOf, { active: '3', limit: '10' }))).toBeInTheDocument()
    expect(screen.getByText(fmt(T.smsBalance, { count: '120' }))).toBeInTheDocument()
    expect(screen.getByText(fmt(T.smsIncluded, { count: '500' }))).toBeInTheDocument()
    expect(screen.getByText('Pharmacie, Statistiques')).toBeInTheDocument()
    expect(screen.getByText('Awa Diallo · +223 00 70 00 00 · compta@example.org')).toBeInTheDocument()
    expect(screen.queryByText(T.attention)).not.toBeInTheDocument()
    expect(screen.queryByText(T.cliniciansOver)).not.toBeInTheDocument()
  })

  it('notes an overdue contract and accounts over the limit, and blocks nothing', async () => {
    serve(subscription({ paidUntil: '2026-09-30', clinicians: { active: 12, limit: 10 } }))
    render(<SubscriptionPanel siteId="site-1" />)

    expect(await screen.findByText(T.attention)).toBeInTheDocument()
    expect(screen.getByText(T.cliniciansOver)).toBeInTheDocument()
    expect(
      screen.getByText(
        fmt(S.platform.contract.stateOverdue, { date: formatRecordedDate('2026-09-30') }),
      ),
    ).toBeInTheDocument()
  })

  it('says no offer is recorded, and counts the accounts without a limit', async () => {
    serve(
      subscription({
        plan: null,
        paidUntil: null,
        clinicians: { active: 2, limit: null },
        billingContact: { name: '', phone: '', email: '' },
      }),
    )
    render(<SubscriptionPanel siteId="site-1" />)

    expect(await screen.findByText(T.noPlan)).toBeInTheDocument()
    expect(screen.getByText(fmt(T.cliniciansUnlimited, { active: '2' }))).toBeInTheDocument()
    expect(screen.getByText(T.billingNone)).toBeInTheDocument()
  })

  it('names the operator’s support to change offer, or says the account manager will', async () => {
    ;(globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__ = {
      support: { phone: '+223 00 00 00 01' },
    }
    serve(subscription())
    render(<SubscriptionPanel siteId="site-1" />)
    expect(await screen.findByText(T.changeBody)).toBeInTheDocument()
    expect(screen.getByText('+223 00 00 00 01')).toBeInTheDocument()
    cleanup()

    delete (globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__
    render(<SubscriptionPanel siteId="site-1" />)
    expect(await screen.findByText(T.changeNone)).toBeInTheDocument()
  })

  it('says the subscription could not be read, and reads it again on retry', async () => {
    const fetchMock = serve(null, 503)
    render(<SubscriptionPanel siteId="site-1" />)
    expect(await screen.findByText(T.loadError)).toBeInTheDocument()

    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify(subscription()), { status: 200 }),
    )
    fireEvent.click(screen.getByRole('button', { name: S.common.retry }))
    expect(await screen.findByText('Centre de santé')).toBeInTheDocument()
  })
})
