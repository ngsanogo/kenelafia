// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BookingApiError, createBookingApi, createCommercialApi } from './api'

afterEach(() => {
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

const request = {
  motiveId: '00000000-0000-4000-8000-0000000000a1',
  start: '2026-10-13T09:00:00',
  returning: false,
  smsReminders: false,
  identity: { family: 'Diallo', given: 'Awa', phone: '+223 00 00 00 01' },
}

describe('the booking page’s server calls', () => {
  it('books under the account signed in on this tab, and anonymously otherwise', async () => {
    const seen: (string | null)[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get('X-Ecosystem-Session'))
        return new Response('{}', { status: 201 })
      }),
    )
    const api = createBookingApi('demo-cdb', '')
    await api.book(request)
    sessionStorage.setItem('kenelafia.ecosystem.session', 'session-token')
    await api.book(request)
    expect(seen).toEqual([null, 'session-token'])
  })

  it('names a refusal by its problem code, and no answer as offline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ code: 'booking.slot_taken' }), { status: 409 })),
    )
    await expect(createBookingApi('demo-cdb', '').book(request)).rejects.toEqual(
      new BookingApiError('booking.slot_taken'),
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('network'))),
    )
    await expect(createBookingApi('demo-cdb', '').catalog()).rejects.toEqual(
      new BookingApiError('offline'),
    )
  })
})

describe('the professional page’s server calls', () => {
  it('reads the published offers and posts a demo request with its trap field', async () => {
    const calls: { url: string; method: string; body: unknown }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({
          url,
          method: init?.method ?? 'GET',
          body: init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined,
        })
        return url.endsWith('/plans')
          ? new Response(JSON.stringify({ plans: [{ id: 'cabinet' }] }), { status: 200 })
          : new Response(JSON.stringify({ ok: true }), { status: 201 })
      }),
    )
    const api = createCommercialApi('')
    expect(await api.plans()).toEqual([{ id: 'cabinet' }])
    const lead = {
      facilityName: 'Cabinet Horizon',
      contactName: 'Awa Diallo',
      phone: '+223 00 70 00 00',
      email: '',
      city: 'Ségou',
      country: '',
      practitionerCount: null,
      planId: null,
      message: '',
      website: '',
    }
    await api.requestDemo(lead)
    expect(calls).toEqual([
      { url: '/api/v1/plans', method: 'GET', body: undefined },
      { url: '/api/v1/leads', method: 'POST', body: lead },
    ])
  })
})
