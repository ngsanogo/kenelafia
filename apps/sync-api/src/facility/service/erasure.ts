import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { withTenant } from '../../db/db.js'
import { erasePatientSubject } from '../../sites/entityPurge.js'
import { appendErasureLedgerEntry } from '../../sites/erasureLedger.js'
import { insertAccessAuditRow } from '../../audit/accessAuditDigest.js'
import { emitIntegrationEvent } from '../../integrations/service.js'
import { purgeAttachmentObjectsForSite } from '../../storage/attachmentPurge.js'

export interface FacilitySubjectErasureResponse {
  /**
   * TRUE only when the erasure was COMPLETE: every row was readable and every attachment object
   * was deleted. A partial erasure must not look identical to a full one, or an operator could
   * tick "right to erasure honoured" when it was not.
   */
  ok: boolean
  purgedEntities: number
  attachmentObjectsPurged: number
  /** Rows that could not be decrypted, so could not be checked. Non-zero ⇒ erasure incomplete. */
  unreadableRows: number
  /** Attachment objects the store refused to delete. Non-zero ⇒ bytes survive on disk. */
  attachmentObjectsFailed: number
  /**
   * Attachment objects the erasure could not even ATTEMPT to delete because the object store was
   * unusable (config absent, or the boot latch fired because it was unreachable / refused
   * encryption). Distinct from `attachmentObjectsFailed` (we tried, the store refused): here we
   * never reached the bytes at all. Non-zero ⇒ erasure incomplete, exactly as failed is — the
   * imaging half of the record survives an erasure the operator would otherwise report as done.
   */
  attachmentObjectsUnreachable: number
  serverTime: string
}

/**
 * On-demand Art. 17 erasure for one patient (facility admin). Soft-deletes + strips PHI server-side,
 * then best-effort erases attachment object bytes. Never logs the patient id.
 */
export async function eraseFacilityPatientSubject(
  pool: pg.Pool,
  siteId: string,
  patientId: string,
  actor: { userId: string; deviceId: string },
): Promise<FacilitySubjectErasureResponse> {
  const { erased, attachmentIds } = await withTenant(pool, siteId, async (client) => {
    const result = await erasePatientSubject(client, siteId, patientId, new Date())
    // Accountability (GDPR Art. 5-2): the most destructive act in the product must leave a
    // nominative trace, so the facility can prove it honoured a request and notice an
    // administrator erasing an inconvenient record. Written INSIDE the erasure transaction, via
    // the single owner of the audit-row/digest pair: if the audit row cannot be stored, the erasure
    // does not happen either, so it can never leave an unprovable trace. A fresh id never
    // conflicts, so a null return here is a genuine anomaly, refused rather than silently erasing
    // without a trace.
    const audit = await insertAccessAuditRow(client, {
      id: randomUUID(),
      siteId,
      deviceId: actor.deviceId,
      userId: actor.userId,
      userIdAttested: 'attested',
      authoritativeUserId: actor.userId,
      action: 'subject-erasure',
      targetType: 'Patient',
      targetId: patientId,
      emergency: false,
      reason: null,
      at: new Date(),
    })
    if (!audit) throw new Error('subject-erasure audit row was not written')
    // Files a PREVIOUS attempt could not delete. Their Attachment rows are already
    // purged, so the walk above no longer returns them, and without this a retry of an incomplete
    // erasure would report the record clean while the X-ray stayed on disk. The surviving
    // `attachment_objects` row is exactly the marker `purgeAttachmentObjectsForSite` keeps for that.
    const { rows: leftovers } = await client.query<{ attachment_id: string }>(
      `SELECT a.attachment_id
         FROM attachment_objects a
         JOIN entities e
           ON e.site_id = a.site_id AND e.entity_type = 'Attachment' AND e.id = a.attachment_id
        WHERE a.site_id = $1 AND e.subject_id = $2 AND e.purged_at IS NOT NULL`,
      [siteId, patientId],
    )
    const attachmentIds = [
      ...new Set([...result.attachmentIds, ...leftovers.map((row) => row.attachment_id)]),
    ]
    return { erased: result, attachmentIds }
  })

  // Bounded concurrency + one batch DB delete, shared with the push-path purge. The three
  // honesty counters are preserved exactly: a store that REFUSED a delete counts as `failed` (the
  // bytes survive — an X-ray outliving an erasure is exactly what the subject asked to remove), a
  // store that was UNUSABLE counts as `unreachable` (we never reached the bytes) — both keep `ok`
  // false below, never spelled like "there were no bytes".
  const {
    purged: attachmentObjectsPurged,
    failed: attachmentObjectsFailed,
    unreachable: attachmentObjectsUnreachable,
  } = await purgeAttachmentObjectsForSite(pool, siteId, attachmentIds)

  // Persist outside pgdata AFTER the live erase succeeds. A restore to a pre-erase PITR point
  // overwrites entity_purges; this ledger is what makes Art. 17 survive that rewind.
  // Fail-closed: if the ledger cannot be written, the HTTP caller sees a failure and re-runs
  // (erase is idempotent). Never log the patient id.
  appendErasureLedgerEntry({
    v: 1,
    siteId,
    subjectId: patientId,
    erasedAt: new Date().toISOString(),
    attachmentIds,
  })

  // Tell the facility's integrations that this subject is gone, so a downstream copy (a warehouse
  // fed by the data feed, a tool fed by a webhook) can forget it too — the "notify recipients"
  // half of a right to erasure. Emitted HERE, where every erasure completes, rather than by each
  // caller, so no erasure path can forget to announce it. The patient id is the opaque UUID the
  // data feed already serves; nothing else about the person is sent. `emitIntegrationEvent` never
  // rejects, so a failure to record the event cannot turn a completed erasure into a reported
  // failure.
  if (erased.purgedEntities > 0) {
    await emitIntegrationEvent(pool, siteId, 'subject.erased', { patientId })
  }

  return {
    ok:
      erased.unreadableRows === 0 && attachmentObjectsFailed === 0 && attachmentObjectsUnreachable === 0,
    purgedEntities: erased.purgedEntities,
    attachmentObjectsPurged,
    unreadableRows: erased.unreadableRows,
    attachmentObjectsFailed,
    attachmentObjectsUnreachable,
    serverTime: new Date().toISOString(),
  }
}
