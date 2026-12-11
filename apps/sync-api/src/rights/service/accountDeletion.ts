import type pg from 'pg'
import { asTenant, withTransaction } from '../../db/db.js'
import { PORTAL_DEVICE_ID } from '../../ecosystem/service.js'
import { emitIntegrationEvent } from '../../integrations/service.js'
import { log } from '../../runtime/observability.js'
import { auditOrAbort, type StaffActor } from './shared.js'

interface AccountDeletion {
  /** False when the account no longer existed (already deleted by the person). */
  deleted: boolean
  /** True when the request being honoured was closed by this call. */
  closedHere: boolean
}

/**
 * Delete `persons` and cascaded control-plane rows only — not `entities` (records erase separately).
 * Audit per known site in the delete transaction; close open account-deletion requests; leave access/
 * erasure requests open.
 */
export async function deleteEcosystemAccount(
  pool: pg.Pool,
  personId: string,
  honouring?: { siteId: string; requestId: string; actor: StaffActor },
): Promise<AccountDeletion> {
  const result = await withTransaction(pool, async (client) => {
    const { rows: places } = await client.query<{ site_id: string }>(
      `SELECT site_id FROM person_memberships WHERE person_id = $1
       UNION SELECT site_id FROM patient_links WHERE person_id = $1
       UNION SELECT site_id FROM chart_grants WHERE patient_person_id = $1 OR grantee_person_id = $1
       UNION SELECT site_id FROM chart_access_requests
              WHERE requester_person_id = $1 OR patient_person_id = $1`,
      [personId],
    )
    const removed = await client.query(`DELETE FROM persons WHERE id = $1`, [personId])
    const deleted = removed.rowCount === 1
    if (deleted) {
      for (const { site_id } of places) {
        await asTenant(client, site_id, (tenant) =>
          auditOrAbort(tenant, {
            siteId: site_id,
            userId: personId,
            deviceId: PORTAL_DEVICE_ID,
            action: 'ecosystem.account_deleted',
            targetType: 'Person',
            targetId: personId,
          }),
        )
      }
    }
    // Cross-tenant update by account id (RLS exception in `../../tenancy/rlsScope.ts`).
    const { rows: closed } = await client.query<{ site_id: string; request_id: string }>(
      `UPDATE subject_requests
          SET status = 'fulfilled', closed_at = now(),
              closed_by = CASE WHEN site_id = $2 AND request_id = $3::uuid THEN $4::uuid END,
              last_attempt_at = now(), last_attempt_complete = true
        WHERE ecosystem_account_id = $1 AND kind = 'account_deletion' AND status = 'received'
        RETURNING site_id, request_id`,
      [
        personId,
        honouring?.siteId ?? null,
        honouring?.requestId ?? null,
        honouring?.actor.userId ?? null,
      ],
    )
    const closedHere = Boolean(
      honouring &&
      closed.some((row) => row.site_id === honouring.siteId && row.request_id === honouring.requestId),
    )
    if (honouring && closedHere) {
      await asTenant(client, honouring.siteId, (tenant) =>
        auditOrAbort(tenant, {
          siteId: honouring.siteId,
          userId: honouring.actor.userId,
          deviceId: honouring.actor.deviceId,
          action: 'subject-request.fulfil',
          targetType: 'SubjectRequest',
          targetId: honouring.requestId,
        }),
      )
    }
    return { deleted, closedHere, places: places.length, closed }
  })
  // Log counts only — not the person id.
  log('info', 'ecosystem_account_deleted', {
    deleted: result.deleted,
    establishments: result.places,
    requestsClosed: result.closed.length,
  })
  for (const row of result.closed) {
    if (honouring && row.site_id === honouring.siteId && row.request_id === honouring.requestId) continue
    await emitIntegrationEvent(pool, row.site_id, 'subject_request.fulfilled', {
      requestId: row.request_id,
      kind: 'account_deletion',
    })
  }
  return { deleted: result.deleted, closedHere: result.closedHere }
}
