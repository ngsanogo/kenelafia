/**
 * Refresh one facility's `ops_extract.entities` as a minimised, pseudonymised snapshot.
 *
 * As tenant: read care + rejoin Patient identity, apply research consent and the allow-list.
 * As owner: replace landing rows and forget absent analytic persons (tenant has no ops_extract grant).
 * Snapshot, not upsert; decrypt failure aborts — a silent hole would look complete.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { asTenant, withTransaction } from '../db/db.js'
import { requireIdentityKeyring, requirePayloadKeyring } from '../config.js'
import { decryptPayload, encryptField } from '../crypto/payloadCrypto.js'
import { insertAccessAuditRow } from '../audit/accessAuditDigest.js'
import { rejoinPatientRows } from '../crypto/identityVault.js'
import type { SitePseudonymiser } from '../omop/pseudonym.js'
import type { Consent } from '@kenelafia/domain/entities'
import { readMergeRootsForResearch, researchPermittedPatients } from '../omop/researchConsent.js'
import { EXTRACT_KINDS, projectForExtract, type ExtractKind, type Skip } from './extractProjection.js'

export interface OpsExtractResult {
  /** Live patients copied (each with a research permit). */
  persons: number
  /** Landing rows written, every kind included. */
  rows: number
  /** Live patients left out because they did not permit research. */
  withoutConsent: number
  /** Records of copied patients that were not copied, by reason. */
  skipped: Record<Skip | 'superseded', number>
  /** Analytic-schema persons removed because the snapshot no longer holds them. */
  personsForgotten: number
}

interface CareRow {
  id: string
  entity_type: string
  payload: Record<string, unknown>
}

/** Rows per INSERT: bounds one statement's parameter arrays, not the snapshot. */
const INSERT_BATCH = 1000

/**
 * Journal actors are device + user; the extract is neither, so both are the nil UUID and
 * `actor_kind = 'system'`.
 */
const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000'

export async function extractSiteToOpsExtract(
  pool: pg.Pool,
  siteId: string,
  pseudonymiser: SitePseudonymiser,
): Promise<OpsExtractResult> {
  const keyring = requirePayloadKeyring()
  const identityKeyring = requireIdentityKeyring()
  return withTransaction(pool, async (client) => {
    // Batch over a whole facility: serving-path timeouts would abort a large site. LOCAL so nothing leaks.
    await client.query('SET LOCAL statement_timeout = 0')
    await client.query('SET LOCAL idle_in_transaction_session_timeout = 0')
    const { care, rootOf } = await asTenant(client, siteId, async (tenant) => {
      const { rows } = await tenant.query<CareRow>(
        `SELECT id, entity_type, payload FROM entities
          WHERE site_id = $1 AND entity_type = ANY($2::text[])
            AND deleted_at IS NULL AND purged_at IS NULL
          ORDER BY entity_type, id`,
        [siteId, [...EXTRACT_KINDS, 'Consent']],
      )
      return {
        care: await rejoinPatientRows(
          tenant,
          siteId,
          rows.map((row) => ({
            id: row.id,
            kind: row.entity_type,
            payload: decryptPayload(keyring, siteId, row.payload),
          })),
          identityKeyring,
        ),
        rootOf: await readMergeRootsForResearch(tenant, keyring, siteId),
      }
    })

    const decrypted = care.map((row) => {
      const { enc: _enc, ...domain } = row.payload
      return { id: row.id, kind: row.kind, domain }
    })
    const permitted = researchPermittedPatients(
      decrypted
        .filter((r) => r.kind === 'Consent')
        .map((r) => ({ ...r.domain, id: r.id }) as unknown as Consent),
      rootOf,
    )
    // A correction is a new observation naming the one it replaces; the replaced one stays out.
    const superseded = new Set(
      decrypted
        .filter((r) => r.kind === 'Observation' && typeof r.domain.supersedes === 'string')
        .map((r) => r.domain.supersedes as string),
    )

    const skipped: OpsExtractResult['skipped'] = {
      incomplete: 0,
      'free-text': 0,
      'diagnosis-withheld': 0,
      'not-occurred': 0,
      superseded: 0,
    }
    const landing: { type: string; id: string; person: string; payload: string }[] = []
    let persons = 0
    let withoutConsent = 0
    // Patients first so a deleted chart or unpermitted patient leaves no orphan landing row.
    const copied = new Set<string>()
    const ordered = [
      ...decrypted.filter((r) => r.kind === 'Patient'),
      ...decrypted.filter((r) => r.kind !== 'Patient' && r.kind !== 'Consent'),
    ]
    for (const row of ordered) {
      const patientId = row.kind === 'Patient' ? row.id : row.domain.patientId
      if (typeof patientId !== 'string' || patientId === '') continue
      if (row.kind === 'Patient' && !permitted.has(patientId)) {
        withoutConsent += 1
        continue
      }
      if (row.kind !== 'Patient' && !copied.has(patientId)) continue
      if (row.kind === 'Observation' && superseded.has(row.id)) {
        skipped.superseded += 1
        continue
      }
      const projected = projectForExtract(row.kind as ExtractKind, row.domain, {
        id: row.id,
        shift: pseudonymiser.shiftDays(patientId),
        pseudonymiser,
      })
      if (typeof projected === 'string') {
        skipped[projected] += 1
        continue
      }
      if (row.kind === 'Patient') {
        persons += 1
        copied.add(patientId)
      }
      landing.push({
        type: row.kind,
        id: row.id,
        person: pseudonymiser.person(patientId),
        payload: JSON.stringify(projected),
      })
    }

    await client.query('DELETE FROM ops_extract.entities WHERE site_id = $1', [siteId])
    for (let i = 0; i < landing.length; i += INSERT_BATCH) {
      const batch = landing.slice(i, i + INSERT_BATCH)
      await client.query(
        `INSERT INTO ops_extract.entities (site_id, entity_type, entity_id, person_key, payload)
         SELECT $1, t.entity_type, t.entity_id, t.person_key, t.payload
           FROM unnest($2::text[], $3::uuid[], $4::text[], $5::jsonb[])
             AS t(entity_type, entity_id, person_key, payload)`,
        [
          siteId,
          batch.map((r) => r.type),
          batch.map((r) => r.id),
          batch.map((r) => r.person),
          batch.map((r) => r.payload),
        ],
      )
    }
    const forgotten = await client.query<{ n: number }>(
      'SELECT ops_extract.forget_absent_persons($1) AS n',
      [siteId],
    )
    // Journal the copy as the facility (counts only) so it appears in its access log.
    await asTenant(client, siteId, (tenant) =>
      insertAccessAuditRow(tenant, {
        id: randomUUID(),
        siteId,
        deviceId: SYSTEM_ACTOR,
        userId: SYSTEM_ACTOR,
        userIdAttested: 'unbound',
        authoritativeUserId: null,
        action: 'export',
        targetType: 'AnalyticsExtract',
        targetId: null,
        emergency: false,
        reason: encryptField(keyring, siteId, `ops_extract persons=${persons} rows=${landing.length}`),
        at: new Date().toISOString(),
        actorKind: 'system',
      }),
    )

    return {
      persons,
      rows: landing.length,
      withoutConsent,
      skipped,
      personsForgotten: Number(forgotten.rows[0]?.n ?? 0),
    }
  })
}
