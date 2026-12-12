import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FacilityHttpError,
  downloadEntitlementReview,
  exportFacilityAccessAuditCsv,
  facilityLogin,
  loadSharedRecord,
  patchFacilitySiteConfig,
} from './facility'
import { ACCESS_AUDIT_QUERY_LIMITS } from '@kenelafia/api-contract'
import { createSyncFetch, loadPersonSession, loadSyncToken } from '@/sync/config'

/**
 * Pins the site-config dual-write deferral: a workstation can hold a device token without a
 * person session (offline-first login), so the server's fail-closed 401 must be treated as
 * "defer, converge later", not an error. The wire is mocked; the server side is proven by the
 * sync-api integration suite.
 */
vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/config')>()),
  createSyncFetch: vi.fn(),
  loadSyncToken: vi.fn(),
  loadPersonSession: vi.fn(),
}))

const tokenMock = vi.mocked(loadSyncToken)
const personMock = vi.mocked(loadPersonSession)
const createFetchMock = vi.mocked(createSyncFetch)

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

let fetchSpy: ReturnType<typeof vi.fn<(path: string, init?: RequestInit) => Promise<Response>>>

beforeEach(() => {
  vi.clearAllMocks()
  fetchSpy = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>()
  createFetchMock.mockReturnValue(fetchSpy)
  tokenMock.mockReturnValue('device-token')
  personMock.mockReturnValue('person-jwt')
})

describe('patchFacilitySiteConfig — deferral vs failure', () => {
  it('defers without touching the network when the workstation has no sync token', async () => {
    tokenMock.mockReturnValue(null)
    await expect(patchFacilitySiteConfig('site-1', { city: 'Demo city' })).resolves.toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('defers without touching the network when no person session exists (local offline-first login)', async () => {
    personMock.mockReturnValue(null)
    await expect(patchFacilitySiteConfig('site-1', { city: 'Demo city' })).resolves.toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('pushes and returns the merged config when both credentials are live', async () => {
    fetchSpy.mockResolvedValue(jsonResponse(200, { config: { city: 'Demo city' } }))
    await expect(patchFacilitySiteConfig('site-1', { city: 'Demo city' })).resolves.toEqual({
      config: { city: 'Demo city' },
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('maps a server person-session refusal to the same deferral (expiry raced the client check)', async () => {
    fetchSpy.mockResolvedValue(jsonResponse(401, { code: 'auth.person_session_required' }))
    await expect(patchFacilitySiteConfig('site-1', { city: 'Demo city' })).resolves.toBeNull()
    fetchSpy.mockResolvedValue(jsonResponse(401, { code: 'auth.person_session_invalid' }))
    await expect(patchFacilitySiteConfig('site-1', { city: 'Demo city' })).resolves.toBeNull()
  })

  it('still propagates every other refusal — the deferral must not become catch → null', async () => {
    // A wrong user/device binding is an anomaly to surface, not a session state to wait out.
    fetchSpy.mockResolvedValue(jsonResponse(401, { code: 'auth.person_device_mismatch' }))
    await expect(patchFacilitySiteConfig('site-1', { city: 'Demo city' })).rejects.toThrow(
      FacilityHttpError,
    )
    fetchSpy.mockResolvedValue(jsonResponse(500, { code: 'internal_error' }))
    await expect(patchFacilitySiteConfig('site-1', { city: 'Demo city' })).rejects.toThrow(
      FacilityHttpError,
    )
  })
})

describe('facilityLogin — timed fetch (#28)', () => {
  it('routes auth:false through createSyncFetch with no bearer (never raw fetch)', async () => {
    fetchSpy.mockResolvedValue(
      jsonResponse(200, {
        deviceToken: 't',
        deviceEnrolled: true,
        stationNo: 3,
        personSession: 'p',
        personSessionExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        user: { userId: 'u', username: 'a', name: 'A', role: 'admin' },
        site: { id: 's1', name: 'CSCOM', modules: {} },
        serverTime: new Date().toISOString(),
      }),
    )
    await facilityLogin({
      username: 'a',
      password: 'b',
      deviceId: '00000000-0000-4000-8000-000000000001',
    })
    expect(createFetchMock).toHaveBeenCalledWith(
      expect.objectContaining({ token: null, personSession: null }),
    )
    expect(fetchSpy).toHaveBeenCalled()
  })
})

describe('loadSharedRecord — the patient id never travels in a URL', () => {
  it('posts the patient id in the body', async () => {
    fetchSpy.mockResolvedValue(
      jsonResponse(200, { clinicianLinked: true, patientLinked: true, establishments: [] }),
    )
    await loadSharedRecord('site-1', 'patient-9')
    const [path, init] = fetchSpy.mock.calls[0] ?? []
    expect(path).toBe('/api/v1/facility/ecosystem/shared-record')
    expect(path).not.toContain('patient-9')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ patientId: 'patient-9' })
  })
})

describe('exportFacilityAccessAuditCsv', () => {
  const csv = (entries: number) =>
    `id,at\n${Array.from({ length: entries }, (_, i) => `e${i},2026-11-01`).join('\n')}\n`

  it('returns the file, whole', async () => {
    fetchSpy.mockResolvedValue(new Response(csv(2), { status: 200 }))
    const { file, capped } = await exportFacilityAccessAuditCsv('site-a', { action: 'print' })
    expect(await file.text()).toBe(csv(2))
    expect(capped).toBe(false)
  })

  it.each([
    [ACCESS_AUDIT_QUERY_LIMITS.exportMax - 1, false],
    [ACCESS_AUDIT_QUERY_LIMITS.exportMax, true],
  ])('says whether the server stopped at its limit (%i entries)', async (entries, capped) => {
    fetchSpy.mockResolvedValue(new Response(csv(entries), { status: 200 }))
    expect((await exportFacilityAccessAuditCsv('site-a')).capped).toBe(capped)
  })
})

describe('downloadEntitlementReview', () => {
  it('asks the server for the requested format and returns the file', async () => {
    fetchSpy.mockResolvedValue(new Response('userId,username\n', { status: 200 }))
    const blob = await downloadEntitlementReview('site-a', 'csv')
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/v1/facility/entitlement-review/export?format=csv',
      expect.objectContaining({ headers: { Accept: 'text/csv' } }),
    )
    expect(await blob.text()).toBe('userId,username\n')
  })

  it('turns a refusal into a typed error carrying the server code', async () => {
    fetchSpy.mockResolvedValue(jsonResponse(403, { code: 'auth.role_required' }))
    await expect(downloadEntitlementReview('site-a', 'json')).rejects.toMatchObject({
      status: 403,
      code: 'auth.role_required',
    })
  })
})
