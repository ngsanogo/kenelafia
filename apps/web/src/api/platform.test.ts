// @vitest-environment jsdom
/** Pins logout: server revoke + local token always cleared (including offline/5xx). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deletePlatformPlan,
  grantPlatformSmsCredit,
  listPlatformLeads,
  loadPlatformToken,
  platformLogin,
  platformLogout,
  renamePlatformSite,
  setPlatformLeadStatus,
  setPlatformSiteSubscription,
} from './platform'

const fetchMock = vi.fn<typeof fetch>()

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function signIn(token = 'operator-token'): Promise<void> {
  fetchMock.mockResolvedValueOnce(json(200, { token }))
  await platformLogin('operator', 'correct horse battery staple')
  fetchMock.mockClear()
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
  sessionStorage.clear()
})

describe('platformLogout', () => {
  it('revokes the session on the server with its own bearer, then forgets it', async () => {
    await signIn()
    fetchMock.mockResolvedValueOnce(json(200, { ok: true }))

    await platformLogout()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toMatch(/\/api\/v1\/platform\/logout$/)
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer operator-token')
    expect(loadPlatformToken()).toBeNull()
  })

  it.each([
    ['the server is unreachable', () => fetchMock.mockRejectedValueOnce(new TypeError('offline'))],
    ['the server fails', () => fetchMock.mockResolvedValueOnce(json(500, { code: 'internal' }))],
    [
      'the session already expired',
      () => fetchMock.mockResolvedValueOnce(json(401, { code: 'auth.invalid_token' })),
    ],
  ])('still signs out locally when %s', async (_label, answer) => {
    await signIn()
    answer()

    await expect(platformLogout()).resolves.toBeUndefined()
    expect(loadPlatformToken()).toBeNull()
  })

  it('sends nothing when no operator is signed in', async () => {
    await platformLogout()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('the console’s commercial calls', () => {
  it('sends each act to its route with its body, under the operator’s bearer', async () => {
    await signIn()
    fetchMock.mockImplementation(async () => json(200, { ok: true, leads: [], balance: 30, lead: {} }))
    const subscription = {
      planId: 'cabinet',
      trialEndsOn: null,
      paidUntil: '2027-10-31',
      billingContact: { name: 'Awa', phone: '', email: '' },
    }

    await renamePlatformSite('site 1', 'Clinique du Fleuve')
    await setPlatformSiteSubscription('site 1', subscription)
    await grantPlatformSmsCredit('site 1', 30, '')
    await grantPlatformSmsCredit('site 1', 30, 'OM 4471')
    await listPlatformLeads('new')
    await listPlatformLeads(null)
    await setPlatformLeadStatus('lead-1', 'declined')
    await deletePlatformPlan('cabinet')

    const sent = fetchMock.mock.calls.map(([url, init]) => [
      String(url).replace(/^.*\/api\/v1/, ''),
      init?.method ?? 'GET',
      init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined,
      new Headers(init?.headers).get('Authorization'),
    ])
    const bearer = 'Bearer operator-token'
    expect(sent).toEqual([
      ['/platform/sites/site%201', 'PATCH', { name: 'Clinique du Fleuve' }, bearer],
      ['/platform/sites/site%201/subscription', 'PUT', subscription, bearer],
      ['/platform/sites/site%201/sms-credits', 'POST', { amount: 30 }, bearer],
      ['/platform/sites/site%201/sms-credits', 'POST', { amount: 30, note: 'OM 4471' }, bearer],
      ['/platform/leads?status=new', 'GET', undefined, bearer],
      ['/platform/leads', 'GET', undefined, bearer],
      ['/platform/leads/lead-1', 'PATCH', { status: 'declined' }, bearer],
      ['/platform/plans/cabinet', 'DELETE', undefined, bearer],
    ])
  })
})
