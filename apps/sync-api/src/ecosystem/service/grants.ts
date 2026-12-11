/**
 * Chart grants and access requests: open, renew, revoke, ask and answer.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  hasPermission,
  normalizeAccountLogin,
  parseChartAccessRequestReason,
  type ChartAccessRequestState,
  type ChartGrantDuration,
  type EcosystemGrant,
  type EcosystemSharedRead,
  type ActiveGrant,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../../config.js'
import { isUniqueViolation } from '../../db/db.js'
import { encryptField } from '../../crypto/payloadCrypto.js'
import {
  PORTAL_DEVICE_ID,
  audit,
  findPerson,
  memberAt,
  personById,
  type Fail,
  type Ok,
  type PersonRow,
} from './common.js'

/** Cap the patient-facing journal so a busy second-opinion week stays readable. */
const SHARED_READ_JOURNAL_LIMIT = 50

export async function grantsOf(pool: pg.Pool, personId: string): Promise<EcosystemGrant[]> {
  const { rows } = await pool.query<{
    id: string
    login: string
    display_name: string
    site_id: string
    name: string
    granted_at: Date
    expires_at: Date | null
  }>(
    `SELECT g.id, p.login, p.display_name, g.site_id, s.name, g.granted_at, g.expires_at
     FROM chart_grants g
     JOIN persons p ON p.id = g.grantee_person_id
     JOIN sites s ON s.id = g.site_id
     WHERE g.patient_person_id = $1
       AND g.revoked_at IS NULL
       AND (g.expires_at IS NULL OR g.expires_at > now())
     ORDER BY g.granted_at DESC`,
    [personId],
  )
  return rows.map((row) => ({
    id: row.id,
    granteeLogin: row.login,
    granteeName: row.display_name,
    sourceSiteId: row.site_id,
    sourceSiteName: row.name,
    grantedAt: row.granted_at.toISOString(),
    expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
  }))
}

export async function sharedReadsOf(pool: pg.Pool, personId: string): Promise<EcosystemSharedRead[]> {
  const { rows } = await pool.query<{
    id: string
    at: Date
    login: string
    display_name: string
    site_id: string
    name: string
  }>(
    `SELECT a.id, a.at, p.login, p.display_name, a.site_id, s.name
     FROM access_audit a
     JOIN patient_links l
       ON l.site_id = a.site_id AND l.patient_id = a.target_id
     JOIN persons p ON p.id = a.user_id
     JOIN sites s ON s.id = a.site_id
     WHERE l.person_id = $1
       AND a.action = 'ecosystem.shared_read'
       AND a.target_type = 'Patient'
     ORDER BY a.at DESC
     LIMIT $2`,
    [personId, SHARED_READ_JOURNAL_LIMIT],
  )
  return rows.map((row) => ({
    id: row.id,
    at: row.at.toISOString(),
    readerLogin: row.login,
    readerName: row.display_name,
    sourceSiteId: row.site_id,
    sourceSiteName: row.name,
  }))
}

export async function activeGrantsFor(
  pool: pg.Pool,
  patientPersonId: string,
  granteePersonId: string,
): Promise<ActiveGrant[]> {
  const { rows } = await pool.query<{ site_id: string; expires_at: Date | null }>(
    `SELECT site_id, expires_at FROM chart_grants
     WHERE patient_person_id = $1 AND grantee_person_id = $2
       AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > now())`,
    [patientPersonId, granteePersonId],
  )
  return rows.map((row) => ({
    patientPersonId,
    granteePersonId,
    sourceSiteId: row.site_id,
    expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
  }))
}

/** Resolve a preset to an absolute expiry, or null for until-revoked. */
function expiresAtFor(duration: ChartGrantDuration | undefined): Date | null {
  if (!duration || duration === 'until_revoked') return null
  const days = duration === '1d' ? 1 : duration === '7d' ? 7 : 30
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000)
}

/**
 * May this person receive a grant at all — do they hold `clinical:read` at ANY establishment?
 * Account directory, like membershipsOf: a named owner read in `../../rlsScope.ts`.
 */
async function granteeCanReceive(pool: pg.Pool, personId: string): Promise<boolean> {
  const { rows } = await pool.query<{ role: string }>(
    `SELECT fu.role
     FROM person_memberships m
     JOIN facility_users fu ON fu.site_id = m.site_id AND fu.user_id = m.facility_user_id
     WHERE m.person_id = $1 AND m.status = 'active'`,
    [personId],
  )
  return rows.some((row) => hasPermission(row.role, 'clinical:read'))
}

/**
 * The live grant for (patient, clinician, source), created if absent. Idempotent: a second
 * "open" is the same grant, not a second row — the partial unique index enforces it and the
 * retry below reads the winner when two requests race.
 */
async function ensureGrant(
  pool: pg.Pool,
  patientPersonId: string,
  grantee: PersonRow,
  sourceSiteId: string,
  duration: ChartGrantDuration = 'until_revoked',
): Promise<EcosystemGrant> {
  const expiresAt = expiresAtFor(duration)
  const openGrant = () =>
    pool.query<{ id: string; granted_at: Date; expires_at: Date | null }>(
      `SELECT id, granted_at, expires_at FROM chart_grants
       WHERE patient_person_id = $1 AND grantee_person_id = $2 AND site_id = $3 AND revoked_at IS NULL`,
      [patientPersonId, grantee.id, sourceSiteId],
    )
  const existing = await openGrant()
  let id = existing.rows[0]?.id
  let grantedAt = existing.rows[0]?.granted_at
  let storedExpiry = existing.rows[0]?.expires_at ?? null
  if (!id) {
    id = randomUUID()
    grantedAt = new Date()
    storedExpiry = expiresAt
    try {
      await pool.query(
        `INSERT INTO chart_grants (id, patient_person_id, grantee_person_id, site_id, granted_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, patientPersonId, grantee.id, sourceSiteId, grantedAt, expiresAt],
      )
    } catch (err) {
      if (!isUniqueViolation(err, 'chart_grants_one_live')) throw err
      const again = await openGrant()
      id = again.rows[0]?.id ?? id
      grantedAt = again.rows[0]?.granted_at ?? grantedAt
      storedExpiry = again.rows[0]?.expires_at ?? storedExpiry
    }
  } else {
    // Renew / rewrite the end time on the same live row (including an already-expired one).
    await pool.query(`UPDATE chart_grants SET expires_at = $1 WHERE id = $2`, [expiresAt, id])
    storedExpiry = expiresAt
  }
  const site = await pool.query<{ name: string }>(`SELECT name FROM sites WHERE id = $1`, [sourceSiteId])
  const chart = await pool.query<{ patient_id: string }>(
    `SELECT patient_id FROM patient_links WHERE person_id = $1 AND site_id = $2`,
    [patientPersonId, sourceSiteId],
  )
  await audit(pool, {
    siteId: sourceSiteId,
    userId: patientPersonId,
    deviceId: PORTAL_DEVICE_ID,
    action: 'ecosystem.grant',
    targetType: 'Patient',
    targetId: chart.rows[0]?.patient_id ?? grantee.id,
  })
  return {
    id,
    granteeLogin: grantee.login,
    granteeName: grantee.display_name,
    sourceSiteId,
    sourceSiteName: site.rows[0]?.name ?? sourceSiteId,
    grantedAt: (grantedAt ?? new Date()).toISOString(),
    expiresAt: storedExpiry ? storedExpiry.toISOString() : null,
  }
}

export async function grantChartAccess(
  pool: pg.Pool,
  patientPersonId: string,
  input: { granteeLogin: string; sourceSiteId: string; duration?: ChartGrantDuration },
): Promise<Ok<EcosystemGrant> | Fail> {
  const login = normalizeAccountLogin(input.granteeLogin)
  if (!login || !input.sourceSiteId) return { ok: false, code: 'ecosystem.grant_refused' }
  const linked = await pool.query(`SELECT 1 FROM patient_links WHERE person_id = $1 AND site_id = $2`, [
    patientPersonId,
    input.sourceSiteId,
  ])
  const grantee = await findPerson(pool, login)
  if (linked.rowCount !== 1 || !grantee || grantee.id === patientPersonId) {
    return { ok: false, code: 'ecosystem.grant_refused' }
  }
  if (!(await granteeCanReceive(pool, grantee.id))) return { ok: false, code: 'ecosystem.grant_refused' }
  return {
    ok: true,
    body: await ensureGrant(pool, patientPersonId, grantee, input.sourceSiteId, input.duration),
  }
}

/**
 * A clinician, on the chart of the establishment they work in, asks the patient to open
 * the patient's other establishments. Idempotent while the first ask is unanswered.
 */
export async function requestChartAccess(
  pool: pg.Pool,
  input: {
    siteId: string
    facilityUserId: string
    patientId: string
    deviceId: string
    reason?: string
  },
): Promise<Ok<ChartAccessRequestState> | Fail> {
  // Refused, never cut: the patient reads exactly what the clinician wrote.
  const reason = parseChartAccessRequestReason(input.reason)
  if (!reason.ok) return { ok: false, code: 'validation.failed' }
  const siteGate = await pool.query<{ verified_at: Date | null }>(
    `SELECT verified_at FROM sites WHERE id = $1 AND status = 'active'`,
    [input.siteId],
  )
  if (!siteGate.rows[0]) return { ok: false, code: 'site.not_found' }
  if (siteGate.rows[0].verified_at == null) return { ok: false, code: 'site.unverified' }

  const clinician = await memberAt(pool, input.siteId, input.facilityUserId)
  if (!clinician || !hasPermission(clinician.role, 'clinical:read')) {
    return { ok: false, code: 'ecosystem.request_refused' }
  }
  const link = await pool.query<{ person_id: string }>(
    `SELECT person_id FROM patient_links WHERE site_id = $1 AND patient_id = $2`,
    [input.siteId, input.patientId],
  )
  const patientPersonId = link.rows[0]?.person_id
  if (!patientPersonId) return { ok: false, code: 'ecosystem.not_linked' }
  if (patientPersonId === clinician.person_id) return { ok: false, code: 'ecosystem.request_refused' }

  const pendingRow = () =>
    pool.query<{ requested_at: Date }>(
      `SELECT requested_at FROM chart_access_requests
       WHERE requester_person_id = $1 AND patient_person_id = $2 AND status = 'pending'`,
      [clinician.person_id, patientPersonId],
    )
  const pending = await pendingRow()
  if (pending.rows[0]) {
    return { ok: true, body: { status: 'pending', at: pending.rows[0].requested_at.toISOString() } }
  }
  const requestedAt = new Date()
  // Sealed like every other free text the server keeps, under the request's own site.
  const reasonEnc = encryptField(requirePayloadKeyring(), input.siteId, reason.value)
  try {
    await pool.query(
      `INSERT INTO chart_access_requests
         (id, requester_person_id, patient_person_id, site_id, requested_at, reason_enc)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [randomUUID(), clinician.person_id, patientPersonId, input.siteId, requestedAt, reasonEnc],
    )
  } catch (err) {
    if (!isUniqueViolation(err, 'chart_access_requests_one_pending')) throw err
    const again = await pendingRow()
    const at = again.rows[0]?.requested_at ?? requestedAt
    return { ok: true, body: { status: 'pending', at: at.toISOString() } }
  }
  await audit(pool, {
    siteId: input.siteId,
    userId: clinician.person_id,
    deviceId: input.deviceId,
    action: 'ecosystem.access_requested',
    targetType: 'Patient',
    targetId: input.patientId,
  })
  return { ok: true, body: { status: 'pending', at: requestedAt.toISOString() } }
}

/**
 * The patient answers a request. Approving names the establishments to open; each
 * becomes a grant to the requester. The requester's own workplace is never opened this way —
 * they already see it — and a list that opens nothing is a decline, not an approval.
 */
export async function resolveChartAccessRequest(
  pool: pg.Pool,
  patientPersonId: string,
  requestId: string,
  decision: { sourceSiteIds: string[]; duration?: ChartGrantDuration },
): Promise<Ok<{ status: 'approved' | 'declined'; grants: EcosystemGrant[] }> | Fail> {
  const found = await pool.query<{ requester_person_id: string; site_id: string }>(
    `SELECT requester_person_id, site_id FROM chart_access_requests
     WHERE id = $1 AND patient_person_id = $2 AND status = 'pending'`,
    [requestId, patientPersonId],
  )
  const request = found.rows[0]
  if (!request) return { ok: false, code: 'ecosystem.request_not_found' }

  const linked = await pool.query<{ site_id: string }>(
    `SELECT site_id FROM patient_links WHERE person_id = $1 AND site_id <> $2`,
    [patientPersonId, request.site_id],
  )
  const openable = new Set(linked.rows.map((row) => row.site_id))
  const chosen = [...new Set(decision.sourceSiteIds)]
  if (chosen.some((siteId) => !openable.has(siteId))) {
    return { ok: false, code: 'ecosystem.request_refused' }
  }
  const grantee = await personById(pool, request.requester_person_id)
  const canReceive = grantee ? await granteeCanReceive(pool, grantee.id) : false
  if (chosen.length > 0 && !canReceive) return { ok: false, code: 'ecosystem.request_refused' }

  const status = chosen.length > 0 ? 'approved' : 'declined'
  const duration = decision.duration ?? 'until_revoked'
  const grants: EcosystemGrant[] = []
  if (grantee) {
    for (const siteId of chosen) {
      grants.push(await ensureGrant(pool, patientPersonId, grantee, siteId, duration))
    }
  }
  await pool.query(
    `UPDATE chart_access_requests SET status = $3, resolved_at = now()
     WHERE id = $1 AND patient_person_id = $2 AND status = 'pending'`,
    [requestId, patientPersonId, status],
  )
  await audit(pool, {
    siteId: request.site_id,
    userId: patientPersonId,
    deviceId: PORTAL_DEVICE_ID,
    action: status === 'approved' ? 'ecosystem.request_approved' : 'ecosystem.request_declined',
    targetType: 'ChartAccessRequest',
    targetId: requestId,
  })
  return { ok: true, body: { status, grants } }
}

export async function latestRequestState(
  pool: pg.Pool,
  requesterPersonId: string,
  patientPersonId: string,
): Promise<ChartAccessRequestState | null> {
  const { rows } = await pool.query<{
    status: ChartAccessRequestState['status']
    requested_at: Date
    resolved_at: Date | null
  }>(
    `SELECT status, requested_at, resolved_at FROM chart_access_requests
     WHERE requester_person_id = $1 AND patient_person_id = $2
     ORDER BY requested_at DESC LIMIT 1`,
    [requesterPersonId, patientPersonId],
  )
  const row = rows[0]
  if (!row) return null
  return { status: row.status, at: (row.resolved_at ?? row.requested_at).toISOString() }
}

export async function revokeChartAccess(
  pool: pg.Pool,
  patientPersonId: string,
  grantId: string,
): Promise<Ok<{ ok: true }> | Fail> {
  const updated = await pool.query<{ site_id: string; grantee_person_id: string }>(
    `UPDATE chart_grants SET revoked_at = now()
     WHERE id = $1 AND patient_person_id = $2 AND revoked_at IS NULL
     RETURNING site_id, grantee_person_id`,
    [grantId, patientPersonId],
  )
  const row = updated.rows[0]
  if (!row) return { ok: false, code: 'ecosystem.grant_refused' }
  await audit(pool, {
    siteId: row.site_id,
    userId: patientPersonId,
    deviceId: PORTAL_DEVICE_ID,
    action: 'ecosystem.revoke',
    targetType: 'ChartGrant',
    targetId: grantId,
  })
  return { ok: true, body: { ok: true } }
}
