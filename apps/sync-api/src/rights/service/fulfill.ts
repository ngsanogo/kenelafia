import type pg from 'pg'
import type {
  SubjectAccessExport,
  SubjectErasureOutcome,
  SubjectRequestFulfilment,
  SubjectRequestStatus,
} from '@kenelafia/api-contract'
import { withTenant, withTransaction } from '../../db/db.js'
import { requirePayloadKeyring } from '../../config.js'
import { eraseFacilityPatientSubject } from '../../facility/service.js'
import { emitIntegrationEvent } from '../../integrations/service.js'
import { readRecordRows, resolveRecordFamily } from '../record.js'
import { deleteEcosystemAccount } from './accountDeletion.js'
import {
  auditOrAbort,
  readRequest,
  REQUEST_COLUMNS,
  type Fail,
  type RequestRow,
  type StaffActor,
} from './shared.js'

/** Close when complete, else record attempt; returns whether this call closed (may emit event). */
async function settleAttempt(
  client: pg.PoolClient,
  siteId: string,
  requestId: string,
  actor: StaffActor,
  complete: boolean,
): Promise<boolean> {
  if (!complete) {
    await client.query(
      `UPDATE subject_requests SET last_attempt_at = now(), last_attempt_complete = false
        WHERE site_id = $1 AND request_id = $2 AND status = 'received'`,
      [siteId, requestId],
    )
    return false
  }
  const closed = await client.query(
    `UPDATE subject_requests
        SET status = 'fulfilled', closed_at = now(), closed_by = $3,
            last_attempt_at = now(), last_attempt_complete = true
      WHERE site_id = $1 AND request_id = $2 AND status = 'received'
      RETURNING request_id`,
    [siteId, requestId, actor.userId],
  )
  if (closed.rowCount === 0) return false
  await auditOrAbort(client, {
    siteId,
    userId: actor.userId,
    deviceId: actor.deviceId,
    action: 'subject-request.fulfil',
    targetType: 'SubjectRequest',
    targetId: requestId,
  })
  return true
}

/** Honour an open request; incomplete attempts stay open with counters on the response. */
export async function fulfillSubjectRequest(
  pool: pg.Pool,
  siteId: string,
  requestId: string,
  actor: StaffActor,
): Promise<({ ok: true } & SubjectRequestFulfilment) | Fail> {
  const found = await withTenant(pool, siteId, async (client) => {
    const { rows } = await client.query<RequestRow>(
      `SELECT ${REQUEST_COLUMNS} FROM subject_requests r WHERE r.site_id = $1 AND r.request_id = $2`,
      [siteId, requestId],
    )
    return rows[0]
  })
  if (!found) return { ok: false, code: 'subject.request_not_found' }
  if (found.status !== 'received') return { ok: false, code: 'subject.request_not_open' }

  if (found.kind === 'access') return fulfilAccess(pool, siteId, found, actor)
  if (found.kind === 'erasure') return fulfilErasure(pool, siteId, found, actor)
  return fulfilAccountDeletion(pool, siteId, found, actor)
}

async function fulfilAccess(
  pool: pg.Pool,
  siteId: string,
  request: RequestRow,
  actor: StaffActor,
): Promise<({ ok: true } & SubjectRequestFulfilment) | Fail> {
  const patientId = request.patient_id
  if (!patientId) return { ok: false, code: 'subject.not_found' }
  const keyring = requirePayloadKeyring()
  const outcome = await withTenant(pool, siteId, async (client) => {
    // `FOR UPDATE` so refusal cannot interleave with export + fulfil.
    const { rows } = await client.query<{ status: SubjectRequestStatus }>(
      `SELECT status FROM subject_requests WHERE site_id = $1 AND request_id = $2 FOR UPDATE`,
      [siteId, request.request_id],
    )
    if (rows[0]?.status !== 'received') return 'not_open' as const
    const family = await resolveRecordFamily(client, keyring, siteId, patientId)
    if (!family.found) return 'not_found' as const
    const read = await readRecordRows(client, keyring, siteId, family.ids)
    // Full-chart decrypt is an access audit before the export leaves the transaction.
    await auditOrAbort(client, {
      siteId,
      userId: actor.userId,
      deviceId: actor.deviceId,
      action: 'subject-access-export',
      targetType: 'Patient',
      targetId: patientId,
    })
    const unreadableRows = read.unreadableRows + family.unreadablePatients
    const access: SubjectAccessExport = {
      requestId: request.request_id,
      patientId,
      recordIds: family.ids,
      exportedAt: new Date().toISOString(),
      unreadableRows,
      entities: read.entities,
    }
    const complete = unreadableRows === 0
    const closed = await settleAttempt(client, siteId, request.request_id, actor, complete)
    return { access, complete, closed }
  })
  if (outcome === 'not_open') return { ok: false, code: 'subject.request_not_open' }
  if (outcome === 'not_found') return { ok: false, code: 'subject.not_found' }
  if (outcome.closed) {
    await emitIntegrationEvent(pool, siteId, 'subject_request.fulfilled', {
      requestId: request.request_id,
      kind: 'access',
    })
  }
  return {
    ok: true,
    complete: outcome.complete,
    request: await readRequest(pool, siteId, request.request_id),
    access: outcome.access,
  }
}

/** After erasure, drop patient links and revoke chart grants on deleted record ids. */
async function detachErasedRecord(pool: pg.Pool, siteId: string, recordIds: string[]): Promise<void> {
  await withTransaction(pool, async (client) => {
    const { rows } = await client.query<{ person_id: string }>(
      `DELETE FROM patient_links WHERE site_id = $1 AND patient_id = ANY($2::uuid[]) RETURNING person_id`,
      [siteId, recordIds],
    )
    for (const { person_id } of rows) {
      await client.query(
        `UPDATE chart_grants SET revoked_at = now()
          WHERE patient_person_id = $1 AND site_id = $2 AND revoked_at IS NULL`,
        [person_id, siteId],
      )
    }
  })
}

async function fulfilErasure(
  pool: pg.Pool,
  siteId: string,
  request: RequestRow,
  actor: StaffActor,
): Promise<({ ok: true } & SubjectRequestFulfilment) | Fail> {
  const patientId = request.patient_id
  if (!patientId) return { ok: false, code: 'subject.not_found' }
  const keyring = requirePayloadKeyring()
  const family = await withTenant(pool, siteId, (client) =>
    resolveRecordFamily(client, keyring, siteId, patientId),
  )
  if (!family.found) return { ok: false, code: 'subject.not_found' }

  // Each family member uses `eraseFacilityPatientSubject` (attachments retried on later attempts).
  const erasure: SubjectErasureOutcome = {
    erasedRecordIds: family.ids,
    purgedEntities: 0,
    attachmentObjectsPurged: 0,
    unreadableRows: family.unreadablePatients,
    attachmentObjectsFailed: 0,
    attachmentObjectsUnreachable: 0,
  }
  let everyRecordClean = true
  for (const id of family.ids) {
    const erased = await eraseFacilityPatientSubject(pool, siteId, id, actor)
    everyRecordClean = everyRecordClean && erased.ok
    erasure.purgedEntities += erased.purgedEntities
    erasure.attachmentObjectsPurged += erased.attachmentObjectsPurged
    erasure.unreadableRows += erased.unreadableRows
    erasure.attachmentObjectsFailed += erased.attachmentObjectsFailed
    erasure.attachmentObjectsUnreachable += erased.attachmentObjectsUnreachable
  }
  const complete = everyRecordClean && family.unreadablePatients === 0

  if (complete) await detachErasedRecord(pool, siteId, family.ids)
  const closed = await withTenant(pool, siteId, (client) =>
    settleAttempt(client, siteId, request.request_id, actor, complete),
  )
  if (closed) {
    // Per-record erase events already emitted; request-only event adds no patient id for downstream.
    await emitIntegrationEvent(pool, siteId, 'subject_request.fulfilled', {
      requestId: request.request_id,
      kind: 'erasure',
    })
  }
  return {
    ok: true,
    complete,
    request: await readRequest(pool, siteId, request.request_id),
    erasure,
  }
}

async function fulfilAccountDeletion(
  pool: pg.Pool,
  siteId: string,
  request: RequestRow,
  actor: StaffActor,
): Promise<({ ok: true } & SubjectRequestFulfilment) | Fail> {
  // Staff-opened account deletion has no ecosystem account id — refuse, do not delete someone else's account.
  const personId = request.ecosystem_account_id
  if (!personId) return { ok: false, code: 'subject.account_deletion_patient_only' }
  const deleted = await deleteEcosystemAccount(pool, personId, {
    siteId,
    requestId: request.request_id,
    actor,
  })
  if (deleted.closedHere) {
    await emitIntegrationEvent(pool, siteId, 'subject_request.fulfilled', {
      requestId: request.request_id,
      kind: 'account_deletion',
    })
  }
  return {
    ok: true,
    complete: true,
    request: await readRequest(pool, siteId, request.request_id),
    accountDeleted: deleted.deleted,
  }
}
