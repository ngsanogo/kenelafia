import type pg from 'pg'
import type {
  PersonSubjectRequest,
  StaffSubjectRequestKind,
  SubjectRequest,
  SubjectRequestKind,
  SubjectRequestOpened,
} from '@kenelafia/api-contract'
import { withTenant } from '../../db/db.js'
import { emitIntegrationEvent } from '../../integrations/service.js'
import { PORTAL_DEVICE_ID } from '../../ecosystem/service.js'
import {
  auditOrAbort,
  insertOrFindOpen,
  readRequest,
  requestState,
  selectRequests,
  toPersonRequest,
  type Fail,
  type StaffActor,
} from './shared.js'

/** Requests of this establishment, open ones first, then newest first, as staff see them. */
export async function listSubjectRequests(pool: pg.Pool, siteId: string): Promise<SubjectRequest[]> {
  return withTenant(pool, siteId, (client) => selectRequests(client, siteId, null))
}

/** Staff-open request; refuse `subject.not_found` when the record is missing or already purged. */
export async function openStaffSubjectRequest(
  pool: pg.Pool,
  input: { siteId: string; kind: StaffSubjectRequestKind; patientId: string; actor: StaffActor },
): Promise<({ ok: true } & SubjectRequestOpened) | Fail> {
  const opened = await withTenant(pool, input.siteId, async (client) => {
    const patient = await client.query(
      `SELECT 1 FROM entities
        WHERE site_id = $1 AND entity_type = 'Patient' AND id = $2::uuid AND purged_at IS NULL`,
      [input.siteId, input.patientId],
    )
    if (patient.rowCount === 0) return null
    const result = await insertOrFindOpen(client, {
      siteId: input.siteId,
      kind: input.kind,
      patientId: input.patientId,
      ecosystemAccountId: null,
      requestedBy: 'staff',
      actorUserId: input.actor.userId,
    })
    if (result.created) {
      await auditOrAbort(client, {
        siteId: input.siteId,
        userId: input.actor.userId,
        deviceId: input.actor.deviceId,
        action: 'subject-request.open',
        targetType: 'SubjectRequest',
        targetId: result.requestId,
      })
    }
    return result
  })
  if (!opened) return { ok: false, code: 'subject.not_found' }
  if (opened.created) {
    await emitIntegrationEvent(pool, input.siteId, 'subject_request.opened', {
      requestId: opened.requestId,
      kind: input.kind,
    })
  }
  return {
    ok: true,
    created: opened.created,
    request: await readRequest(pool, input.siteId, opened.requestId),
  }
}

/** Person files from `/pro/compte`; refuse `ecosystem.not_linked` when the site has no link or membership. */
export async function openPersonSubjectRequest(
  pool: pg.Pool,
  personId: string,
  siteId: string,
  kind: SubjectRequestKind,
): Promise<({ ok: true } & SubjectRequestOpened<PersonSubjectRequest>) | Fail> {
  const link = await pool.query<{ patient_id: string }>(
    `SELECT patient_id FROM patient_links WHERE person_id = $1 AND site_id = $2`,
    [personId, siteId],
  )
  const patientId = link.rows[0]?.patient_id ?? null
  if (kind === 'account_deletion') {
    if (!patientId) {
      const member = await pool.query(
        `SELECT 1 FROM person_memberships WHERE person_id = $1 AND site_id = $2 AND status = 'active'`,
        [personId, siteId],
      )
      if (member.rowCount === 0) return { ok: false, code: 'ecosystem.not_linked' }
    }
  } else if (!patientId) {
    return { ok: false, code: 'ecosystem.not_linked' }
  }

  const opened = await withTenant(pool, siteId, async (client) => {
    const result = await insertOrFindOpen(client, {
      siteId,
      kind,
      // Account deletion is keyed by ecosystem account, not patient id.
      patientId: kind === 'account_deletion' ? null : patientId,
      ecosystemAccountId: personId,
      requestedBy: 'patient',
      actorUserId: null,
    })
    if (result.created) {
      await auditOrAbort(client, {
        siteId,
        userId: personId,
        deviceId: PORTAL_DEVICE_ID,
        action: 'subject-request.open',
        targetType: 'SubjectRequest',
        targetId: result.requestId,
      })
    }
    return result
  })
  if (opened.created) {
    await emitIntegrationEvent(pool, siteId, 'subject_request.opened', {
      requestId: opened.requestId,
      kind,
    })
  }
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<Parameters<typeof toPersonRequest>[0]>(
      `SELECT r.request_id, r.site_id, s.name, r.kind, r.status, r.created_at, r.closed_at
         FROM subject_requests r JOIN sites s ON s.id = r.site_id
        WHERE r.site_id = $1 AND r.request_id = $2`,
      [siteId, opened.requestId],
    ),
  )
  return { ok: true, created: opened.created, request: toPersonRequest(rows[0]) }
}

/** Cross-site list for the account; table-owner read (RLS exception in `../../tenancy/rlsScope.ts`). */
export async function listPersonSubjectRequests(
  pool: pg.Pool,
  personId: string,
): Promise<PersonSubjectRequest[]> {
  const { rows } = await pool.query<Parameters<typeof toPersonRequest>[0]>(
    `SELECT r.request_id, r.site_id, s.name, r.kind, r.status, r.created_at, r.closed_at
       FROM subject_requests r JOIN sites s ON s.id = r.site_id
      WHERE r.ecosystem_account_id = $1
      ORDER BY r.created_at DESC
      LIMIT 100`,
    [personId],
  )
  return rows.map(toPersonRequest)
}

/** Staff refuse an open request. Audited; a closed or unknown request is named as such. */
export async function refuseSubjectRequest(
  pool: pg.Pool,
  siteId: string,
  requestId: string,
  actor: StaffActor,
): Promise<{ ok: true; request: SubjectRequest } | Fail> {
  const outcome = await withTenant(pool, siteId, async (client) => {
    const updated = await client.query(
      `UPDATE subject_requests SET status = 'refused', closed_at = now(), closed_by = $3
        WHERE site_id = $1 AND request_id = $2 AND status = 'received'
        RETURNING request_id`,
      [siteId, requestId, actor.userId],
    )
    if (updated.rowCount === 0) {
      return (await requestState(client, siteId, requestId)) === null
        ? ('subject.request_not_found' as const)
        : ('subject.request_not_open' as const)
    }
    await auditOrAbort(client, {
      siteId,
      userId: actor.userId,
      deviceId: actor.deviceId,
      action: 'subject-request.refuse',
      targetType: 'SubjectRequest',
      targetId: requestId,
    })
    return 'refused' as const
  })
  if (outcome !== 'refused') return { ok: false, code: outcome }
  return { ok: true, request: await readRequest(pool, siteId, requestId) }
}
