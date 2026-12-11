import type {
  LeadStatus,
  Plan,
  PlanFields,
  PlatformPlansResponse,
  SalesLead,
  SalesLeadsResponse,
  SiteSubscription,
  CreateSiteRequest,
  CreateSiteResponse,
  ListSitesResponse,
  ListVerificationDocumentsResponse,
  PlatformLoginResponse,
  PlatformMfaResetRequest,
  RegenerateInstallationKeyResponse,
  SiteSummary,
  SystemHealthResponse,
  UpdateSiteModulesRequest,
  VerificationDocumentCompleteResponse,
  VerificationDocumentDownloadUrlResponse,
  VerificationDocumentKind,
  VerificationDocumentUploadUrlResponse,
} from '@kenelafia/api-contract'
import { createSyncFetch, readProblem } from '@/sync/config'

const PLATFORM_TOKEN_KEY = 'kenelafia-platform-token'

export class PlatformHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly mfaTicket?: string,
    readonly otpauthUrl?: string,
    readonly totpSecret?: string,
  ) {
    super(code)
    this.name = 'PlatformHttpError'
  }
}

/** Password succeeded; second factor owed (enroll or verify). */
export class PlatformMfaChallenge extends Error {
  constructor(
    readonly code: 'auth.mfa_required' | 'auth.mfa_enrollment_required',
    readonly mfaTicket: string,
    readonly otpauthUrl?: string,
    readonly totpSecret?: string,
  ) {
    super(code)
    this.name = 'PlatformMfaChallenge'
  }
}

function savePlatformToken(token: string): void {
  sessionStorage.setItem(PLATFORM_TOKEN_KEY, token)
}

export function loadPlatformToken(): string | null {
  return sessionStorage.getItem(PLATFORM_TOKEN_KEY)
}

function clearPlatformToken(): void {
  sessionStorage.removeItem(PLATFORM_TOKEN_KEY)
}

async function platformFetch<T>(path: string, init: RequestInit & { auth?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  }
  if (init.auth !== false) {
    const token = loadPlatformToken()
    if (!token) throw new PlatformHttpError(401, 'missing_token')
    headers.Authorization = `Bearer ${token}`
  }
  // `token: null` keeps the device bearer off this path; platform JWT is set above.
  const fetchFn = createSyncFetch({ token: null, personSession: null })
  const res = await fetchFn(path, { ...init, headers })
  if (!res.ok) {
    const problem = await readProblem(res)
    throw new PlatformHttpError(
      res.status,
      problem.code,
      problem.mfaTicket,
      problem.otpauthUrl,
      problem.totpSecret,
    )
  }
  return (await res.json()) as T
}

export async function platformLogin(username: string, password: string): Promise<PlatformLoginResponse> {
  try {
    const body = await platformFetch<PlatformLoginResponse>('/api/v1/platform/login', {
      method: 'POST',
      auth: false,
      body: JSON.stringify({ username, password }),
    })
    savePlatformToken(body.token)
    return body
  } catch (err) {
    if (
      err instanceof PlatformHttpError &&
      (err.code === 'auth.mfa_required' || err.code === 'auth.mfa_enrollment_required') &&
      err.mfaTicket
    ) {
      throw new PlatformMfaChallenge(err.code, err.mfaTicket, err.otpauthUrl, err.totpSecret)
    }
    throw err
  }
}

export async function completePlatformMfa(ticket: string, code: string): Promise<PlatformLoginResponse> {
  const body = await platformFetch<PlatformLoginResponse>('/api/v1/platform/mfa/complete', {
    method: 'POST',
    auth: false,
    body: JSON.stringify({ ticket, code }),
  })
  savePlatformToken(body.token)
  return body
}

/**
 * Clears the local token first, then best-effort server revoke so copies elsewhere die too.
 * Never rejects (offline / 5xx / already expired still sign out locally).
 */
export async function platformLogout(): Promise<void> {
  const token = loadPlatformToken()
  clearPlatformToken()
  if (!token) return
  await platformFetch('/api/v1/platform/logout', {
    method: 'POST',
    auth: false,
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => undefined)
}

export async function fetchPlatformSystemHealth(): Promise<SystemHealthResponse> {
  return platformFetch<SystemHealthResponse>('/api/v1/platform/system-health')
}

export async function listPlatformSites(): Promise<ListSitesResponse> {
  return platformFetch('/api/v1/platform/sites')
}

export async function createPlatformSite(input: CreateSiteRequest): Promise<CreateSiteResponse> {
  return platformFetch('/api/v1/platform/sites', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function suspendPlatformSite(siteId: string): Promise<void> {
  await platformFetch(`/api/v1/platform/sites/${siteId}`, {
    method: 'PATCH',
    body: JSON.stringify({ status: 'suspended' }),
  })
}

export async function activatePlatformSite(siteId: string): Promise<void> {
  await platformFetch(`/api/v1/platform/sites/${siteId}`, {
    method: 'PATCH',
    body: JSON.stringify({ status: 'active' }),
  })
}

export async function verifyPlatformSite(siteId: string): Promise<void> {
  await platformFetch(`/api/v1/platform/sites/${siteId}/verify`, { method: 'POST' })
}

export async function listPlatformVerificationDocuments(
  siteId: string,
): Promise<ListVerificationDocumentsResponse> {
  return platformFetch(`/api/v1/platform/sites/${encodeURIComponent(siteId)}/verification-documents`)
}

export async function beginPlatformVerificationUpload(
  siteId: string,
  input: {
    kind: VerificationDocumentKind
    fileName: string
    sha256: string
    size: number
    contentType: string
  },
): Promise<VerificationDocumentUploadUrlResponse> {
  return platformFetch(
    `/api/v1/platform/sites/${encodeURIComponent(siteId)}/verification-documents/upload-url`,
    { method: 'POST', body: JSON.stringify(input) },
  )
}

export async function completePlatformVerificationUpload(
  siteId: string,
  documentId: string,
  sha256: string,
): Promise<VerificationDocumentCompleteResponse> {
  return platformFetch(
    `/api/v1/platform/sites/${encodeURIComponent(siteId)}/verification-documents/${encodeURIComponent(documentId)}/complete`,
    { method: 'POST', body: JSON.stringify({ sha256 }) },
  )
}

export async function downloadPlatformVerificationDocument(
  siteId: string,
  documentId: string,
): Promise<VerificationDocumentDownloadUrlResponse> {
  return platformFetch(
    `/api/v1/platform/sites/${encodeURIComponent(siteId)}/verification-documents/${encodeURIComponent(documentId)}/download-url`,
  )
}

export async function updatePlatformSiteModules(
  siteId: string,
  moduleFlags: UpdateSiteModulesRequest['moduleFlags'],
): Promise<SiteSummary> {
  const body = await platformFetch<{ site: SiteSummary }>(
    `/api/v1/platform/sites/${encodeURIComponent(siteId)}/modules`,
    {
      method: 'PUT',
      body: JSON.stringify({ moduleFlags } satisfies UpdateSiteModulesRequest),
    },
  )
  return body.site
}

export async function deletePlatformSite(siteId: string): Promise<void> {
  await platformFetch(`/api/v1/platform/sites/${siteId}`, { method: 'DELETE' })
}

/** MFA reset for a facility ADMINISTRATOR only (`mfa.reset_not_administrator` otherwise). */
export async function resetPlatformAdministratorMfa(siteId: string, username: string): Promise<void> {
  await platformFetch(`/api/v1/platform/sites/${encodeURIComponent(siteId)}/mfa-reset`, {
    method: 'POST',
    body: JSON.stringify({ username } satisfies PlatformMfaResetRequest),
  })
}

/**
 * Rotates the enroll-token hash (invalidates the old key) when the one-time key was lost
 * before first enrolment.
 */
export async function regeneratePlatformInstallationKey(
  siteId: string,
): Promise<RegenerateInstallationKeyResponse> {
  return platformFetch(`/api/v1/platform/sites/${siteId}/regenerate-installation-key`, {
    method: 'POST',
  })
}

/** Rename; code prefix never moves. */
export async function renamePlatformSite(siteId: string, name: string): Promise<void> {
  await platformFetch(`/api/v1/platform/sites/${encodeURIComponent(siteId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  })
}

export async function setPlatformSiteSubscription(
  siteId: string,
  subscription: SiteSubscription,
): Promise<void> {
  await platformFetch(`/api/v1/platform/sites/${encodeURIComponent(siteId)}/subscription`, {
    method: 'PUT',
    body: JSON.stringify(subscription),
  })
}

export async function grantPlatformSmsCredit(
  siteId: string,
  amount: number,
  note: string,
): Promise<{ balance: number }> {
  return platformFetch(`/api/v1/platform/sites/${encodeURIComponent(siteId)}/sms-credits`, {
    method: 'POST',
    body: JSON.stringify({ amount, ...(note ? { note } : {}) }),
  })
}

export async function listPlatformPlans(): Promise<PlatformPlansResponse> {
  return platformFetch('/api/v1/platform/plans')
}

export async function createPlatformPlan(plan: Plan): Promise<void> {
  await platformFetch('/api/v1/platform/plans', { method: 'POST', body: JSON.stringify(plan) })
}

export async function updatePlatformPlan(planId: string, fields: PlanFields): Promise<void> {
  await platformFetch(`/api/v1/platform/plans/${encodeURIComponent(planId)}`, {
    method: 'PUT',
    body: JSON.stringify(fields),
  })
}

export async function deletePlatformPlan(planId: string): Promise<void> {
  await platformFetch(`/api/v1/platform/plans/${encodeURIComponent(planId)}`, { method: 'DELETE' })
}

/** All leads when `status` is null. */
export async function listPlatformLeads(status: LeadStatus | null): Promise<SalesLeadsResponse> {
  const query = status ? `?status=${encodeURIComponent(status)}` : ''
  return platformFetch(`/api/v1/platform/leads${query}`)
}

export async function setPlatformLeadStatus(leadId: string, status: LeadStatus): Promise<SalesLead> {
  const body = await platformFetch<{ lead: SalesLead }>(
    `/api/v1/platform/leads/${encodeURIComponent(leadId)}`,
    { method: 'PATCH', body: JSON.stringify({ status }) },
  )
  return body.lead
}
