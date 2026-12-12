import type {
  AccessReviewRequest,
  EmergencyAccessReasonResponse,
  EmergencyAccessResponse,
  EmergencyAccessReview,
  EmergencyAccessStatus,
  EmergencyReviewDecision,
  ChartAccessRequestState,
  FacilityAccessAuditQuery,
  FacilityLoginRequest,
  FacilityMfaCodeRequest,
  FacilityMfaCompleteRequest,
  FacilityMfaModePatch,
  FacilityMfaProof,
  FacilityMfaUsersResponse,
  MfaMode,
  PasswordHash,
  SharedRecord,
  SharedRecordRequest,
  FacilityAccessAuditResponse,
  FacilityDevicesResponse,
  FacilityKeyVaultPutRequest,
  FacilityKeyVaultResponse,
  FacilityLoginResponse,
  FacilityMfaConfirmResponse,
  FacilityMfaSetupResponse,
  FacilityMfaStatusResponse,
  FacilitySecurityPatch,
  FacilitySiteConfigPatch,
  FacilitySiteInfo,
  ListVerificationDocumentsResponse,
  RegenerateInstallationKeyResponse,
  SiteConfig,
  SiteSecuritySettings,
  StaffSubjectRequestKind,
  SubjectRequest,
  SubjectRequestFulfilment,
  SubjectRequestOpened,
  VerificationDocumentCompleteResponse,
  VerificationDocumentKind,
  VerificationDocumentUploadUrlResponse,
} from '@kenelafia/api-contract'
import { ACCESS_AUDIT_QUERY_LIMITS } from '@kenelafia/api-contract'
import { createSyncFetch, loadPersonSession, loadSyncToken, readProblem } from '@/sync/config'

export class FacilityHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly mfaTicket?: string,
    readonly otpauthUrl?: string,
    readonly totpSecret?: string,
    readonly webauthnAvailable?: boolean,
  ) {
    super(code)
    this.name = 'FacilityHttpError'
  }
}

async function facilityFetch<T>(
  path: string,
  init: RequestInit & { auth?: boolean; siteId?: string } = {},
): Promise<T> {
  const fetchFn =
    init.auth === false
      ? createSyncFetch({ siteId: init.siteId, token: null, personSession: null })
      : createSyncFetch({ siteId: init.siteId })
  const res = await fetchFn(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers as Record<string, string> | undefined),
    },
  })
  if (!res.ok) {
    const problem = await readProblem(res)
    throw new FacilityHttpError(
      res.status,
      problem.code,
      problem.mfaTicket,
      problem.otpauthUrl,
      problem.totpSecret,
      problem.webauthnAvailable,
    )
  }
  return (await res.json()) as T
}

export async function facilityLogin(input: FacilityLoginRequest): Promise<FacilityLoginResponse> {
  return facilityFetch('/api/v1/facility/login', {
    method: 'POST',
    auth: false,
    body: JSON.stringify(input),
  })
}

/**
 * Server-side person-session invalidation. Best-effort: a network failure still
 * clears the local JWT; the stolen copy dies when the bump reaches the server.
 */
export async function facilityLogout(siteId: string): Promise<void> {
  await facilityFetch('/api/v1/facility/logout', { method: 'POST', siteId })
}

/** The facility key vault, or `null` while no member has published one. */
export async function getFacilityKeyVault(siteId: string): Promise<FacilityKeyVaultResponse | null> {
  try {
    return await facilityFetch<FacilityKeyVaultResponse>('/api/v1/facility/key-vault', { siteId })
  } catch (err) {
    if (err instanceof FacilityHttpError && err.code === 'keyvault.not_found') return null
    throw err
  }
}

/** Publish the vault; a `keyvault.conflict` means another workstation published first. */
export async function putFacilityKeyVault(
  siteId: string,
  body: FacilityKeyVaultPutRequest,
): Promise<FacilityKeyVaultResponse> {
  return facilityFetch('/api/v1/facility/key-vault', {
    method: 'PUT',
    siteId,
    body: JSON.stringify(body),
  })
}

export async function patchFacilitySecurity(
  siteId: string,
  patch: FacilitySecurityPatch,
): Promise<{ security: SiteSecuritySettings }> {
  return facilityFetch('/api/v1/facility/security', {
    method: 'PATCH',
    siteId,
    body: JSON.stringify(patch),
  })
}

/**
 * Push post-provisioning site configuration to the server home. Returns the merged config, or
 * `null` when the push is DEFERRED: no sync token (not enrolled/online) or no person session (the
 * JWT only exists after a server login, so the route would fail-closed anyway). Any other error
 * (network, 5xx, a wrong user/device binding) still propagates so the caller can surface "saved
 * locally, server push failed".
 */
export async function patchFacilitySiteConfig(
  siteId: string,
  patch: FacilitySiteConfigPatch,
): Promise<{ config: SiteConfig } | null> {
  if (!loadSyncToken(siteId)) return null
  if (!loadPersonSession(siteId)) return null
  try {
    return await facilityFetch('/api/v1/facility/site-config', {
      method: 'PATCH',
      siteId,
      body: JSON.stringify(patch),
    })
  } catch (err) {
    if (
      err instanceof FacilityHttpError &&
      (err.code === 'auth.person_session_required' || err.code === 'auth.person_session_invalid')
    ) {
      return null
    }
    throw err
  }
}

export async function regenerateInstallationKey(
  siteId: string,
): Promise<RegenerateInstallationKeyResponse> {
  return facilityFetch('/api/v1/facility/regenerate-installation-key', { method: 'POST', siteId })
}

export async function listFacilityDevices(siteId: string): Promise<FacilityDevicesResponse> {
  return facilityFetch('/api/v1/facility/devices', { siteId })
}

/** Central-journal read for admins: counts + filtered entries with labels. */
export async function fetchFacilityAccessAudit(
  siteId: string,
  query: FacilityAccessAuditQuery = {},
): Promise<FacilityAccessAuditResponse> {
  const qs = new URLSearchParams()
  if (query.from) qs.set('from', query.from)
  if (query.to) qs.set('to', query.to)
  if (query.userId) qs.set('userId', query.userId)
  if (query.action) qs.set('action', query.action)
  if (query.targetId) qs.set('targetId', query.targetId)
  if (query.limit != null) qs.set('limit', String(query.limit))
  if (query.before) qs.set('before', query.before)
  if (query.beforeId) qs.set('beforeId', query.beforeId)
  const suffix = qs.size > 0 ? `?${qs.toString()}` : ''
  return facilityFetch(`/api/v1/facility/access-audit${suffix}`, { siteId })
}

/**
 * CSV download of the filtered central journal (never includes encrypted reason). The server stops
 * at its most recent `exportMax` entries: `capped` says that older ones may be missing.
 */
export async function exportFacilityAccessAuditCsv(
  siteId: string,
  query: {
    from?: string
    to?: string
    userId?: string
    action?: string
    targetId?: string
  } = {},
): Promise<{ file: Blob; capped: boolean }> {
  const qs = new URLSearchParams()
  if (query.from) qs.set('from', query.from)
  if (query.to) qs.set('to', query.to)
  if (query.userId) qs.set('userId', query.userId)
  if (query.action) qs.set('action', query.action)
  if (query.targetId) qs.set('targetId', query.targetId)
  const suffix = qs.size > 0 ? `?${qs.toString()}` : ''
  const fetchFn = createSyncFetch({ siteId })
  const res = await fetchFn(`/api/v1/facility/access-audit/export${suffix}`, {
    headers: { Accept: 'text/csv' },
  })
  if (!res.ok) throw new FacilityHttpError(res.status, (await readProblem(res)).code)
  const csv = await res.text()
  const entries = csv.trimEnd().split('\n').length - 1
  return {
    file: new Blob([csv], { type: 'text/csv;charset=utf-8' }),
    capped: entries >= ACCESS_AUDIT_QUERY_LIMITS.exportMax,
  }
}

/** Emergency rows of the central journal, pending or reviewed (ADR 0009). Ids only, no reason. */
export async function fetchEmergencyAccess(
  siteId: string,
  status: EmergencyAccessStatus,
): Promise<EmergencyAccessResponse> {
  return facilityFetch(`/api/v1/facility/emergency-access?status=${status}`, { siteId })
}

/** The justification of one emergency row, for its reviewer. Needs a recent password proof. */
export async function fetchEmergencyAccessReason(
  siteId: string,
  auditId: string,
): Promise<EmergencyAccessReasonResponse> {
  return facilityFetch(`/api/v1/facility/emergency-access/${encodeURIComponent(auditId)}/reason`, {
    siteId,
  })
}

/** Record the decision on one emergency row, once. Needs a recent password proof. */
export async function postEmergencyAccessReview(
  siteId: string,
  auditId: string,
  decision: EmergencyReviewDecision,
): Promise<{ review: EmergencyAccessReview }> {
  return facilityFetch(`/api/v1/facility/emergency-access/${encodeURIComponent(auditId)}/review`, {
    method: 'POST',
    siteId,
    body: JSON.stringify({ decision }),
  })
}

export async function revokeFacilityDevice(siteId: string, deviceId: string): Promise<void> {
  await facilityFetch(`/api/v1/facility/devices/${deviceId}`, { method: 'DELETE', siteId })
}

export async function upsertFacilityUserOnServer(
  siteId: string,
  input: {
    userId: string
    username: string
    name: string
    role: string
    passwordHash: PasswordHash
  },
): Promise<void> {
  if (!loadSyncToken(siteId)) return
  await facilityFetch('/api/v1/facility/users', {
    method: 'POST',
    siteId,
    body: JSON.stringify(input),
  })
}

export async function loadSharedRecord(siteId: string, patientId: string): Promise<SharedRecord> {
  // No device session: fail immediately rather than wait out a network timeout.
  if (!loadSyncToken(siteId)) throw new FacilityHttpError(0, 'request_failed')
  // POST, not GET: the patient id must never ride in a URL the access log keeps.
  const body: SharedRecordRequest = { patientId }
  return facilityFetch('/api/v1/facility/ecosystem/shared-record', {
    method: 'POST',
    siteId,
    body: JSON.stringify(body),
  })
}

/** The clinician asks the patient to open their other establishments. */
export async function requestSharedRecordAccess(
  siteId: string,
  patientId: string,
  reason = '',
): Promise<ChartAccessRequestState> {
  if (!loadSyncToken(siteId)) throw new FacilityHttpError(0, 'request_failed')
  return facilityFetch('/api/v1/facility/ecosystem/access-request', {
    method: 'POST',
    siteId,
    body: JSON.stringify({ patientId, ...(reason ? { reason } : {}) }),
  })
}

export async function linkPatientAccount(
  siteId: string,
  patientId: string,
  login: string,
): Promise<void> {
  if (!loadSyncToken(siteId)) throw new FacilityHttpError(0, 'request_failed')
  await facilityFetch('/api/v1/facility/ecosystem/patient-link', {
    method: 'POST',
    siteId,
    body: JSON.stringify({ login, patientId }),
  })
}

export async function linkMembershipAccount(
  siteId: string,
  facilityUserId: string,
  login: string,
): Promise<void> {
  if (!loadSyncToken(siteId)) throw new FacilityHttpError(0, 'request_failed')
  await facilityFetch('/api/v1/facility/ecosystem/membership', {
    method: 'POST',
    siteId,
    body: JSON.stringify({ login, facilityUserId }),
  })
}

export async function completeFacilityMfa(
  input: FacilityMfaCompleteRequest,
): Promise<FacilityLoginResponse> {
  return facilityFetch('/api/v1/facility/mfa/complete', {
    method: 'POST',
    auth: false,
    body: JSON.stringify(input),
  })
}

/** Begin a passkey assertion for an open MFA login ticket (no person session yet). */
export async function beginFacilityMfaWebAuthn(ticket: string): Promise<{
  options: import('@simplewebauthn/browser').PublicKeyCredentialRequestOptionsJSON
  serverTime: string
}> {
  return facilityFetch('/api/v1/facility/mfa/webauthn/begin', {
    method: 'POST',
    auth: false,
    body: JSON.stringify({ ticket }),
  })
}

export async function listFacilityMfaUsers(siteId: string): Promise<FacilityMfaUsersResponse> {
  return facilityFetch('/api/v1/facility/mfa/users', { siteId })
}

export async function patchFacilityUserMfa(
  siteId: string,
  userId: string,
  mfaMode: MfaMode,
): Promise<void> {
  await facilityFetch(`/api/v1/facility/mfa/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    siteId,
    body: JSON.stringify({ mfaMode } satisfies FacilityMfaModePatch),
  })
}

/** An administrator resets a person's authenticator; they enrol again when next challenged. */
export async function resetFacilityUserMfa(siteId: string, userId: string): Promise<void> {
  await facilityFetch(`/api/v1/facility/mfa/users/${encodeURIComponent(userId)}/reset`, {
    method: 'POST',
    siteId,
    body: '{}',
  })
}

/** Give a colleague closed for inactivity their access back (ADR 0004). */
export async function reopenFacilityUser(siteId: string, userId: string): Promise<void> {
  await facilityFetch(`/api/v1/facility/users/${encodeURIComponent(userId)}/reopen`, {
    method: 'POST',
    siteId,
    body: '{}',
  })
}

/** The signed-in person's own second-factor state. */
export async function getOwnMfaStatus(siteId: string): Promise<FacilityMfaStatusResponse> {
  return facilityFetch('/api/v1/facility/mfa', { siteId })
}

/**
 * Start (or replace) one's own authenticator. The answer is a CANDIDATE: nothing changes until
 * `confirmOwnMfa` shows a code from it. Whoever already holds a second factor shows it in `proof`.
 */
export async function setupOwnMfa(
  siteId: string,
  proof: FacilityMfaProof,
): Promise<FacilityMfaSetupResponse> {
  return facilityFetch('/api/v1/facility/mfa/setup', {
    method: 'POST',
    siteId,
    body: JSON.stringify(proof),
  })
}

export async function confirmOwnMfa(siteId: string, code: string): Promise<FacilityMfaConfirmResponse> {
  return facilityFetch('/api/v1/facility/mfa/confirm', {
    method: 'POST',
    siteId,
    body: JSON.stringify({ code } satisfies FacilityMfaCodeRequest),
  })
}

/** Turn one's own authenticator off — a valid code, and only when nobody requires it. */
export async function disableOwnMfa(siteId: string, code: string): Promise<void> {
  await facilityFetch('/api/v1/facility/mfa/disable', {
    method: 'POST',
    siteId,
    body: JSON.stringify({ code } satisfies FacilityMfaCodeRequest),
  })
}

export type FacilityWebAuthnCredential = {
  credentialId: string
  backedUp: boolean
  createdAt: string
  lastUsedAt: string | null
}

/** List passkeys registered for the signed-in person. */
export async function listOwnWebAuthnCredentials(
  siteId: string,
): Promise<{ credentials: FacilityWebAuthnCredential[]; serverTime: string }> {
  return facilityFetch('/api/v1/facility/mfa/webauthn/credentials', { siteId })
}

/** Ask for one of the person's own passkeys, to prove a change to their second factor (step-up). */
export async function beginOwnWebAuthnProof(siteId: string): Promise<{
  options: import('@simplewebauthn/browser').PublicKeyCredentialRequestOptionsJSON
  serverTime: string
}> {
  return facilityFetch('/api/v1/facility/mfa/webauthn/prove/begin', {
    method: 'POST',
    siteId,
    body: '{}',
  })
}

/** Begin passkey registration (step-up, and the second factor already held). */
export async function beginOwnWebAuthnRegistration(
  siteId: string,
  proof: FacilityMfaProof,
): Promise<{
  options: import('@simplewebauthn/browser').PublicKeyCredentialCreationOptionsJSON
  serverTime: string
}> {
  return facilityFetch('/api/v1/facility/mfa/webauthn/register/begin', {
    method: 'POST',
    siteId,
    body: JSON.stringify(proof),
  })
}

/** Finish passkey registration with the authenticator attestation. */
export async function finishOwnWebAuthnRegistration(
  siteId: string,
  input: { challenge: string; response: Record<string, unknown> },
): Promise<{ credentialId: string; serverTime: string }> {
  return facilityFetch('/api/v1/facility/mfa/webauthn/register/finish', {
    method: 'POST',
    siteId,
    body: JSON.stringify(input),
  })
}

/** Remove one of the person's own passkeys (step-up, and the second factor already held). */
export async function deleteOwnWebAuthnCredential(
  siteId: string,
  credentialId: string,
  proof: FacilityMfaProof,
): Promise<void> {
  await facilityFetch(`/api/v1/facility/mfa/webauthn/credentials/${encodeURIComponent(credentialId)}`, {
    method: 'DELETE',
    siteId,
    body: JSON.stringify(proof),
  })
}

export async function listIntegrationKeys(siteId: string) {
  return facilityFetch<{ keys: import('@kenelafia/api-contract').FacilityApiKeySummary[] }>(
    '/api/v1/facility/integrations/keys',
    { siteId },
  )
}

export async function createIntegrationKey(siteId: string, name: string) {
  return facilityFetch<import('@kenelafia/api-contract').FacilityApiKeyCreated>(
    '/api/v1/facility/integrations/keys',
    { method: 'POST', siteId, body: JSON.stringify({ name }) },
  )
}

export async function revokeIntegrationKey(siteId: string, keyId: string): Promise<void> {
  await facilityFetch(`/api/v1/facility/integrations/keys/${encodeURIComponent(keyId)}`, {
    method: 'DELETE',
    siteId,
  })
}

export async function listIntegrationWebhooks(siteId: string) {
  return facilityFetch<{ webhooks: import('@kenelafia/api-contract').FacilityWebhookSummary[] }>(
    '/api/v1/facility/integrations/webhooks',
    { siteId },
  )
}

export async function createIntegrationWebhook(
  siteId: string,
  input: { url: string; events: import('@kenelafia/api-contract').WebhookEventKind[] },
) {
  return facilityFetch<import('@kenelafia/api-contract').FacilityWebhookCreated>(
    '/api/v1/facility/integrations/webhooks',
    { method: 'POST', siteId, body: JSON.stringify(input) },
  )
}

export async function deleteIntegrationWebhook(siteId: string, webhookId: string): Promise<void> {
  await facilityFetch(`/api/v1/facility/integrations/webhooks/${encodeURIComponent(webhookId)}`, {
    method: 'DELETE',
    siteId,
  })
}

/** Switch a webhook back on after the server turned it off for repeated failures. */
export async function enableIntegrationWebhook(siteId: string, webhookId: string): Promise<void> {
  await facilityFetch(`/api/v1/facility/integrations/webhooks/${encodeURIComponent(webhookId)}/enable`, {
    method: 'POST',
    siteId,
    body: '{}',
  })
}

/** Data-subject requests of this establishment, newest first. */
export async function listSubjectRequests(siteId: string): Promise<{ requests: SubjectRequest[] }> {
  return facilityFetch('/api/v1/facility/subject-requests', { siteId })
}

/**
 * Register a request for one patient record. The server checks that the record exists here; an
 * open request of the same kind for the same record comes back with `created: false`.
 */
export async function openSubjectRequest(
  siteId: string,
  input: { kind: StaffSubjectRequestKind; patientId: string },
): Promise<SubjectRequestOpened> {
  return facilityFetch('/api/v1/facility/subject-requests', {
    method: 'POST',
    siteId,
    body: JSON.stringify(input),
  })
}

/** Honour a request. `complete: false` means it stayed open; the counters say what was left. */
export async function fulfillSubjectRequest(
  siteId: string,
  requestId: string,
): Promise<SubjectRequestFulfilment> {
  return facilityFetch(`/api/v1/facility/subject-requests/${encodeURIComponent(requestId)}/fulfill`, {
    method: 'POST',
    siteId,
    body: '{}',
  })
}

export async function refuseSubjectRequest(
  siteId: string,
  requestId: string,
): Promise<{ request: SubjectRequest }> {
  return facilityFetch(`/api/v1/facility/subject-requests/${encodeURIComponent(requestId)}/refuse`, {
    method: 'POST',
    siteId,
    body: '{}',
  })
}

export async function listFacilityVerificationDocuments(
  siteId: string,
): Promise<ListVerificationDocumentsResponse> {
  return facilityFetch('/api/v1/facility/verification-documents', { siteId })
}

export async function beginFacilityVerificationUpload(
  siteId: string,
  input: {
    kind: VerificationDocumentKind
    fileName: string
    sha256: string
    size: number
    contentType: string
  },
): Promise<VerificationDocumentUploadUrlResponse> {
  return facilityFetch('/api/v1/facility/verification-documents/upload-url', {
    method: 'POST',
    siteId,
    body: JSON.stringify(input),
  })
}

export async function completeFacilityVerificationUpload(
  siteId: string,
  documentId: string,
  sha256: string,
): Promise<VerificationDocumentCompleteResponse> {
  return facilityFetch(
    `/api/v1/facility/verification-documents/${encodeURIComponent(documentId)}/complete`,
    {
      method: 'POST',
      siteId,
      body: JSON.stringify({ sha256 }),
    },
  )
}

export async function deleteFacilityVerificationDocument(
  siteId: string,
  documentId: string,
): Promise<void> {
  await facilityFetch(`/api/v1/facility/verification-documents/${encodeURIComponent(documentId)}`, {
    method: 'DELETE',
    siteId,
  })
}

export interface EntitlementReviewLatest {
  reviewId: string
  reviewedBy: string
  reviewedAt: string
  /** The accounts the review kept. */
  subjectUserIds: string[]
  /** The accounts whose access the review removed. */
  removedUserIds: string[]
  note?: string
}

export async function fetchEntitlementReview(
  siteId: string,
): Promise<{ latest: EntitlementReviewLatest | null }> {
  return facilityFetch('/api/v1/facility/entitlement-review', { siteId })
}

/** Record a review with a decision for every open account (ADR 0002). */
export async function postEntitlementReview(
  siteId: string,
  review: AccessReviewRequest,
): Promise<{ latest: EntitlementReviewLatest }> {
  return facilityFetch('/api/v1/facility/entitlement-review', {
    method: 'POST',
    siteId,
    body: JSON.stringify(review),
  })
}

/** The roster with its attestation state, as a file to hand to an auditor. */
export async function downloadEntitlementReview(siteId: string, format: 'csv' | 'json'): Promise<Blob> {
  const fetchFn = createSyncFetch({ siteId })
  const res = await fetchFn(`/api/v1/facility/entitlement-review/export?format=${format}`, {
    headers: { Accept: format === 'csv' ? 'text/csv' : 'application/json' },
  })
  if (!res.ok) throw new FacilityHttpError(res.status, (await readProblem(res)).code)
  return res.blob()
}

export type { FacilitySiteInfo, FacilityLoginResponse }
