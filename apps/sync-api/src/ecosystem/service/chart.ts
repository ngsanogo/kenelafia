/**
 * Own-chart and shared-chart reads across linked establishments.
 */
import type pg from 'pg'
import {
  hasPermission,
  projectChartFacts,
  shareableFacts,
  grantIsActive,
  type ChartFact,
  type EcosystemChart,
  type SharedRecord,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../../config.js'
import { withTenant } from '../../db/db.js'
import { decryptPayload } from '../../crypto/payloadCrypto.js'
import { PORTAL_DEVICE_ID, audit, memberAt, personById, type Fail, type Ok } from './common.js'
import { activeGrantsFor, grantsOf, latestRequestState, sharedReadsOf } from './grants.js'
import { accountOfRecord, linkedRecordsOf, type LinkedRecord } from './linkedRecords.js'

/**
 * The facts of one linked record, read under its establishment's tenant.
 *
 * A row that will not decrypt fails the whole read rather than being logged and dropped: silently
 * skipping it would show the clinician and the patient a record with a fact missing and no sign of
 * it. A record that fails loudly is the one that gets repaired.
 */
async function factsAt(pool: pg.Pool, { siteId, recordId, ids }: LinkedRecord): Promise<ChartFact[]> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM entities
       WHERE site_id = $1
         AND deleted_at IS NULL
         AND purged_at IS NULL
         AND (subject_id = ANY($2::text[]) OR (entity_type = 'Patient' AND id = $3::uuid))`,
      [siteId, ids, recordId],
    ),
  )
  const keyring = requirePayloadKeyring()
  const payloads = rows.map((row) => {
    const payload = decryptPayload(keyring, siteId, row.payload)
    // The rows of a merged duplicate still name it.
    return ids.includes(String(payload.patientId)) ? { ...payload, patientId: recordId } : payload
  })
  return projectChartFacts(payloads, recordId)
}

export async function readOwnChart(pool: pg.Pool, personId: string): Promise<Ok<EcosystemChart> | Fail> {
  const row = await personById(pool, personId)
  if (!row) return { ok: false, code: 'ecosystem.session_invalid' }
  const establishments = []
  for (const record of await linkedRecordsOf(pool, personId)) {
    establishments.push({
      siteId: record.siteId,
      siteName: record.siteName,
      patientId: record.patientId,
      facts: await factsAt(pool, record),
    })
    await audit(pool, {
      siteId: record.siteId,
      userId: personId,
      deviceId: PORTAL_DEVICE_ID,
      action: 'ecosystem.chart_read',
      targetType: 'Patient',
      targetId: record.patientId,
    })
  }
  return {
    ok: true,
    body: {
      establishments,
      grants: await grantsOf(pool, personId),
      sharedReads: await sharedReadsOf(pool, personId),
    },
  }
}

export async function sharedRecord(
  pool: pg.Pool,
  input: { siteId: string; facilityUserId: string; patientId: string; deviceId: string },
): Promise<SharedRecord> {
  const clinician = await memberAt(pool, input.siteId, input.facilityUserId)
  if (!clinician || !hasPermission(clinician.role, 'clinical:read')) {
    return { clinicianLinked: false, patientLinked: false, establishments: [], request: null }
  }
  const patientPersonId = await accountOfRecord(pool, input.siteId, input.patientId)
  if (!patientPersonId) {
    return { clinicianLinked: true, patientLinked: false, establishments: [], request: null }
  }
  const request = await latestRequestState(pool, clinician.person_id, patientPersonId)
  const grants = await activeGrantsFor(pool, patientPersonId, clinician.person_id)
  const establishments = []
  const opened = await linkedRecordsOf(
    pool,
    patientPersonId,
    (siteId) =>
      siteId !== input.siteId && grantIsActive(grants, patientPersonId, clinician.person_id, siteId),
  )
  for (const other of opened) {
    const facts = shareableFacts(await factsAt(pool, other))
    if (facts.length === 0) continue
    const grant = grants.find(
      (row) =>
        row.patientPersonId === patientPersonId &&
        row.granteePersonId === clinician.person_id &&
        row.sourceSiteId === other.siteId,
    )
    establishments.push({
      siteId: other.siteId,
      siteName: other.siteName,
      patientId: other.patientId,
      facts,
      grantExpiresAt: grant?.expiresAt ?? null,
    })
    await audit(pool, {
      siteId: other.siteId,
      userId: clinician.person_id,
      deviceId: input.deviceId,
      action: 'ecosystem.shared_read',
      targetType: 'Patient',
      targetId: other.patientId,
    })
  }
  return { clinicianLinked: true, patientLinked: true, establishments, request }
}
