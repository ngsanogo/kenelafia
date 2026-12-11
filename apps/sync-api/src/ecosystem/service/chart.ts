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

/**
 * The facts of one patient at one establishment, read under that establishment's tenant.
 *
 * A row that will not decrypt fails the whole read rather than being logged and dropped: silently
 * skipping it would show the clinician and the patient a record with a fact missing and no sign of
 * it. A record that fails loudly is the one that gets repaired.
 */
async function factsAt(pool: pg.Pool, siteId: string, patientId: string): Promise<ChartFact[]> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM entities
       WHERE site_id = $1
         AND deleted_at IS NULL
         AND purged_at IS NULL
         AND (subject_id = $2 OR (entity_type = 'Patient' AND id = $2::uuid))`,
      [siteId, patientId],
    ),
  )
  const keyring = requirePayloadKeyring()
  const payloads = rows.map((row) => decryptPayload(keyring, siteId, row.payload))
  return projectChartFacts(payloads, patientId)
}

export async function readOwnChart(pool: pg.Pool, personId: string): Promise<Ok<EcosystemChart> | Fail> {
  const row = await personById(pool, personId)
  if (!row) return { ok: false, code: 'ecosystem.session_invalid' }
  const { rows } = await pool.query<{ site_id: string; name: string; patient_id: string }>(
    `SELECT l.site_id, s.name, l.patient_id
     FROM patient_links l
     JOIN sites s ON s.id = l.site_id
     WHERE l.person_id = $1
     ORDER BY s.name`,
    [personId],
  )
  const establishments = []
  for (const link of rows) {
    establishments.push({
      siteId: link.site_id,
      siteName: link.name,
      patientId: link.patient_id,
      facts: await factsAt(pool, link.site_id, link.patient_id),
    })
    await audit(pool, {
      siteId: link.site_id,
      userId: personId,
      deviceId: PORTAL_DEVICE_ID,
      action: 'ecosystem.chart_read',
      targetType: 'Patient',
      targetId: link.patient_id,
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
  const link = await pool.query<{ person_id: string }>(
    `SELECT person_id FROM patient_links WHERE site_id = $1 AND patient_id = $2`,
    [input.siteId, input.patientId],
  )
  const patientPersonId = link.rows[0]?.person_id
  if (!patientPersonId) {
    return { clinicianLinked: true, patientLinked: false, establishments: [], request: null }
  }
  const request = await latestRequestState(pool, clinician.person_id, patientPersonId)
  const others = await pool.query<{ site_id: string; name: string; patient_id: string }>(
    `SELECT l.site_id, s.name, l.patient_id
     FROM patient_links l
     JOIN sites s ON s.id = l.site_id
     WHERE l.person_id = $1 AND l.site_id <> $2
     ORDER BY s.name`,
    [patientPersonId, input.siteId],
  )
  const grants = await activeGrantsFor(pool, patientPersonId, clinician.person_id)
  const establishments = []
  for (const other of others.rows) {
    if (!grantIsActive(grants, patientPersonId, clinician.person_id, other.site_id)) continue
    const facts = shareableFacts(await factsAt(pool, other.site_id, other.patient_id))
    if (facts.length === 0) continue
    const grant = grants.find(
      (row) =>
        row.patientPersonId === patientPersonId &&
        row.granteePersonId === clinician.person_id &&
        row.sourceSiteId === other.site_id,
    )
    establishments.push({
      siteId: other.site_id,
      siteName: other.name,
      patientId: other.patient_id,
      facts,
      grantExpiresAt: grant?.expiresAt ?? null,
    })
    await audit(pool, {
      siteId: other.site_id,
      userId: clinician.person_id,
      deviceId: input.deviceId,
      action: 'ecosystem.shared_read',
      targetType: 'Patient',
      targetId: other.patient_id,
    })
  }
  return { clinicianLinked: true, patientLinked: true, establishments, request }
}
