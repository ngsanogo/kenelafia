import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { type EntityKind, isUuidV4 } from '@kenelafia/api-contract'
import { patientOfAllergySummary } from '@kenelafia/domain/fhir/patientProjection'
import { withTenant } from '../db/db.js'
import { requireIdentityKeyring, requirePayloadKeyring } from '../config.js'
import { decryptPayload, encryptField, type PayloadKeyring } from '../crypto/payloadCrypto.js'
import { insertAccessAuditRow } from '../audit/accessAuditDigest.js'
import { rejoinPatientRows } from '../crypto/identityVault.js'
import {
  parseDocumentReferenceId,
  parseMedicationRequestId,
  projectEntityToFhir,
  type FhirProjectionContext,
} from './projectors.js'
import { mergeRootOf, readMergeParents } from '../rights/record.js'
import { subjectIdOf } from '../sites/entityPurge.js'
import { loadSensitiveEncounterIds, withholdsSensitiveContent } from '../sync/sensitiveAccess.js'
import {
  FHIR_EXPORT_KINDS,
  FHIR_READ_RESOURCE_TYPES,
  FHIR_SOURCE_KINDS,
  type FhirReadResourceType,
  type FhirResource,
} from './types.js'

/** The resources one page of `$export` holds; the next page is asked for with its cursor. */
export const FHIR_BULK_EXPORT_MAX_RESOURCES = 5_000

/** Keyset page size for whole-site export walks. */
const KEYSET_PAGE = 500

export interface FhirReadAuth {
  siteId: string
  deviceId: string
  userId: string
  /** Person-session correlation (`accessAuditSessionId`) on every journal row. */
  sessionId: string
  /**
   * `clinical:read:sensitive`, revokes included. Omitted is fail-closed: sensitive visits
   * and the rows that name them do not leave.
   */
  mayReadSensitive?: boolean
}

/**
 * One `access_audit` row per patient disclosed, same request id for the whole response.
 * Runs in the read's transaction before commit: a journal failure rolls the read back so nothing
 * leaves. `reason` names interaction + type (never an id) and is encrypted like every audit reason.
 */
/** Null when the caller may read sensitive visits; otherwise the sensitive encounter ids. */
async function sensitiveEncounterGate(
  client: pg.PoolClient,
  auth: FhirReadAuth,
): Promise<ReadonlySet<string> | null> {
  if (auth.mayReadSensitive === true) return null
  return loadSensitiveEncounterIds(client, auth.siteId, requirePayloadKeyring())
}

function hiddenAsSensitive(
  row: { kind: string; payload: Record<string, unknown> },
  gate: ReadonlySet<string> | null,
): boolean {
  if (!gate) return false
  return withholdsSensitiveContent(row.kind, row.payload, gate)
}

async function journalDisclosure(
  client: pg.PoolClient,
  auth: FhirReadAuth,
  targetType: 'FhirRead' | 'FhirBulkExport',
  patientIds: Iterable<string>,
  reason: string,
): Promise<void> {
  const requestId = randomUUID()
  const at = new Date().toISOString()
  const sealedReason = encryptField(requirePayloadKeyring(), auth.siteId, reason)
  for (const patientId of new Set(patientIds)) {
    await insertAccessAuditRow(client, {
      id: randomUUID(),
      siteId: auth.siteId,
      deviceId: auth.deviceId,
      userId: auth.userId,
      userIdAttested: 'attested',
      authoritativeUserId: auth.userId,
      action: 'export',
      targetType,
      targetId: patientId,
      emergency: false,
      reason: sealedReason,
      at,
      sessionId: auth.sessionId,
      requestId,
    })
  }
}

const stripEnc = (payload: Record<string, unknown>) => {
  const { enc: _e, ...d } = payload
  return d
}

interface StoredRow {
  id: string
  kind: EntityKind
  hlc: string
  payload: Record<string, unknown>
}

interface RawRow {
  id: string
  entity_type: EntityKind
  updated_at_hlc: string
  payload: Record<string, unknown>
}

interface Keyrings {
  payload: PayloadKeyring
  identity: PayloadKeyring
}

function requireKeyrings(): Keyrings {
  return { payload: requirePayloadKeyring(), identity: requireIdentityKeyring() }
}

/** What one response reads with: the keys, and which records the facility has merged. */
interface Reader extends Keyrings {
  /** The record a patient id stands for: itself, or the one that absorbed it. */
  survivorOf: (patientId: string) => string
  /** Every id the rows of these patients may carry: their own and those of absorbed duplicates. */
  withDuplicates: (patientIds: readonly string[]) => string[]
}

/**
 * A merge deletes the duplicate and moves none of its rows. Read by one id only, a search on the
 * survivor would answer half a history, and half a list of allergies, with nothing to show it.
 *
 * A merge that cannot be read stops the response: it would be short without saying so.
 */
async function openReader(client: pg.PoolClient, keyrings: Keyrings, siteId: string): Promise<Reader> {
  const { parentOf, unreadable } = await readMergeParents(client, keyrings.payload, siteId, {
    tombstonesOnly: true,
  })
  if (unreadable > 0) {
    throw new Error(`FHIR read refused: ${unreadable} deleted Patient row(s) do not decrypt`)
  }
  const survivorOf = mergeRootOf(parentOf)
  return {
    ...keyrings,
    survivorOf,
    withDuplicates: (patientIds) => {
      const asked = new Set(patientIds)
      return [
        ...asked,
        ...[...parentOf.keys()].filter((id) => !asked.has(id) && asked.has(survivorOf(id))),
      ]
    },
  }
}

/**
 * Decrypt rows and rejoin Patient identity from the vault in the caller's tenant transaction,
 * so no resource is projected from a stub that lost its name, and name the surviving record on the
 * rows of a merged duplicate. Every FHIR decrypt goes through here.
 */
async function readRows(
  client: pg.PoolClient,
  reader: Reader,
  siteId: string,
  raws: readonly RawRow[],
): Promise<StoredRow[]> {
  const rows = await rejoinPatientRows(
    client,
    siteId,
    raws.map((row) => ({
      id: row.id,
      kind: row.entity_type,
      hlc: row.updated_at_hlc,
      payload: decryptPayload(reader.payload, siteId, row.payload),
    })),
    reader.identity,
  )
  return rows.map((row) => {
    const payload = stripEnc(row.payload)
    const { patientId } = payload
    return typeof patientId === 'string'
      ? { ...row, payload: { ...payload, patientId: reader.survivorOf(patientId) } }
      : { ...row, payload }
  })
}

function supersededIn(rows: readonly StoredRow[]): Set<string> {
  const out = new Set<string>()
  for (const row of rows) {
    if (row.kind !== 'Prescription') continue
    const supersedes = (row.payload as { supersedes?: unknown }).supersedes
    if (typeof supersedes === 'string') out.add(supersedes)
  }
  return out
}

/** Site-wide superseded prescription ids (whole-site export must know them before keyset order). */
async function siteSupersededPrescriptions(
  client: pg.PoolClient,
  reader: Reader,
  siteId: string,
): Promise<Set<string>> {
  const out = new Set<string>()
  let after: { hlc: string; id: string } | null = null
  for (;;) {
    const page: RawRow[] = (
      await client.query<RawRow>(
        `SELECT id, entity_type, updated_at_hlc, payload FROM entities
          WHERE site_id = $1 AND entity_type = 'Prescription' AND deleted_at IS NULL AND purged_at IS NULL
            AND ($2::text IS NULL OR (updated_at_hlc, id) > ($2::text, $3::uuid))
          ORDER BY updated_at_hlc, id
          LIMIT ${KEYSET_PAGE}`,
        [siteId, after?.hlc ?? null, after?.id ?? null],
      )
    ).rows
    if (page.length === 0) return out
    for (const id of supersededIn(await readRows(client, reader, siteId, page))) out.add(id)
    const last = page[page.length - 1]
    after = { hlc: last.updated_at_hlc, id: last.id }
  }
}

async function projectionContextFor(
  client: pg.PoolClient,
  reader: Reader,
  siteId: string,
  patientIds: readonly string[],
): Promise<FhirProjectionContext> {
  const rows = await patientRows(client, reader, siteId, patientIds, ['Prescription'])
  return { supersededPrescriptionIds: supersededIn(rows) }
}

/**
 * Live rows of `kinds` for `patientIds`, merged duplicates included, decrypted, in export order
 * (kind, HLC, id).
 * Patients by PK; compartment via `subject_id` (set on every write from `patientId`, `sync/apply.ts`).
 */
async function patientRows(
  client: pg.PoolClient,
  reader: Reader,
  siteId: string,
  patientIds: readonly string[],
  kinds: readonly EntityKind[],
): Promise<StoredRow[]> {
  const out: StoredRow[] = []
  if (kinds.includes('Patient')) {
    const { rows } = await client.query<RawRow>(
      `SELECT id, entity_type, updated_at_hlc, payload FROM entities
        WHERE site_id = $1 AND entity_type = 'Patient' AND id = ANY($2::uuid[])
          AND deleted_at IS NULL AND purged_at IS NULL`,
      [siteId, patientIds],
    )
    out.push(...(await readRows(client, reader, siteId, rows)))
  }
  const compartment = kinds.filter((kind) => kind !== 'Patient')
  if (compartment.length > 0) {
    const { rows } = await client.query<RawRow>(
      `SELECT id, entity_type, updated_at_hlc, payload FROM entities
        WHERE site_id = $1 AND entity_type = ANY($2::text[]) AND subject_id = ANY($3::text[])
          AND deleted_at IS NULL AND purged_at IS NULL`,
      [siteId, compartment, reader.withDuplicates(patientIds)],
    )
    out.push(...(await readRows(client, reader, siteId, rows)))
  }
  // Byte order matching PostgreSQL on these columns — not locale collation.
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  const order = (kind: EntityKind) => kinds.indexOf(kind)
  return out.sort((a, b) => order(a.kind) - order(b.kind) || cmp(a.hlc, b.hlc) || cmp(a.id, b.id))
}

async function livePatientsExist(
  client: pg.PoolClient,
  siteId: string,
  patientIds: readonly string[],
): Promise<boolean> {
  if (!patientIds.every((id) => isUuidV4(id))) return false
  const { rows } = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM entities
      WHERE site_id = $1 AND entity_type = 'Patient' AND id = ANY($2::uuid[])
        AND deleted_at IS NULL AND purged_at IS NULL`,
    [siteId, patientIds],
  )
  return rows[0]?.n === new Set(patientIds).size
}

/** Stored kind(s) + entity id for a FHIR resource id, or null. */
function sourceOf(
  resourceType: FhirReadResourceType,
  resourceId: string,
): { kinds: readonly EntityKind[]; entityId: string } | null {
  if (resourceType === 'MedicationRequest') {
    const parsed = parseMedicationRequestId(resourceId)
    return parsed && isUuidV4(parsed.prescriptionId)
      ? { kinds: ['Prescription'], entityId: parsed.prescriptionId }
      : null
  }
  if (resourceType === 'DocumentReference') {
    const parsed = parseDocumentReferenceId(resourceId)
    return parsed && isUuidV4(parsed.entityId)
      ? { kinds: [parsed.kind], entityId: parsed.entityId }
      : null
  }
  if (resourceType === 'AllergyIntolerance') {
    const patientId = patientOfAllergySummary(resourceId)
    if (patientId !== null) {
      return isUuidV4(patientId) ? { kinds: ['Patient'], entityId: patientId } : null
    }
  }
  return isUuidV4(resourceId) ? { kinds: FHIR_SOURCE_KINDS[resourceType], entityId: resourceId } : null
}

/**
 * Read one resource by FHIR id, journalled against its patient. Null when missing — non-UUID ids
 * return null without a `::uuid` cast.
 */
export async function readFhirResourceAudited(
  pool: pg.Pool,
  auth: FhirReadAuth,
  resourceType: FhirReadResourceType,
  resourceId: string,
): Promise<FhirResource | null> {
  const source = sourceOf(resourceType, resourceId)
  if (!source) return null
  const keyrings = requireKeyrings()
  return withTenant(pool, auth.siteId, async (client) => {
    const reader = await openReader(client, keyrings, auth.siteId)
    const gate = await sensitiveEncounterGate(client, auth)
    for (const kind of source.kinds) {
      const { rows } = await client.query<RawRow>(
        `SELECT id, entity_type, updated_at_hlc, payload FROM entities
          WHERE site_id = $1 AND entity_type = $2 AND id = $3::uuid
            AND deleted_at IS NULL AND purged_at IS NULL`,
        [auth.siteId, kind, source.entityId],
      )
      if (!rows[0]) continue
      const [row] = await readRows(client, reader, auth.siteId, rows)
      if (hiddenAsSensitive(row, gate)) continue
      // No patient subject → cannot journal → does not leave.
      const patientId = subjectIdOf(kind, row.id, row.payload)
      const ctx =
        kind === 'Prescription' && patientId
          ? await projectionContextFor(client, reader, auth.siteId, [patientId])
          : {}
      const found = projectEntityToFhir(kind, row.payload, ctx).find(
        (r) => r.resourceType === resourceType && r.id === resourceId,
      )
      if (!found || !patientId) continue
      await journalDisclosure(client, auth, 'FhirRead', [patientId], `fhir read ${resourceType}`)
      return found
    }
    return null
  })
}

export type FhirSearchResult =
  { status: 'patient-not-found' } | { status: 'ok'; total: number; resources: FhirResource[] }

/**
 * Compartment search (or Patient by `_id`). `_count` caps the page; `total` is always the full match
 * count. Unknown live patient → `patient-not-found` (never an empty allergy list for a mistyped id);
 * Patient `_id` miss → empty bundle (FHIR). Journal even when nothing matched.
 */
export async function searchFhirByPatientAudited(
  pool: pg.Pool,
  auth: FhirReadAuth,
  resourceType: FhirReadResourceType,
  patientId: string,
  count?: number,
): Promise<FhirSearchResult> {
  const keyrings = requireKeyrings()
  return withTenant(pool, auth.siteId, async (client) => {
    const reader = await openReader(client, keyrings, auth.siteId)
    if (resourceType !== 'Patient' && !(await livePatientsExist(client, auth.siteId, [patientId]))) {
      return { status: 'patient-not-found' }
    }
    const loaded = isUuidV4(patientId)
      ? await patientRows(client, reader, auth.siteId, [patientId], FHIR_SOURCE_KINDS[resourceType])
      : []
    const gate = await sensitiveEncounterGate(client, auth)
    const rows = loaded.filter((row) => !hiddenAsSensitive(row, gate))
    const ctx: FhirProjectionContext = { supersededPrescriptionIds: supersededIn(rows) }
    const matches = rows.flatMap((row) =>
      projectEntityToFhir(row.kind, row.payload, ctx).filter((r) => r.resourceType === resourceType),
    )
    if (resourceType !== 'Patient' || matches.length > 0) {
      await journalDisclosure(
        client,
        auth,
        'FhirRead',
        [patientId],
        `fhir search ${resourceType} n=${matches.length}`,
      )
    }
    const resources = count === undefined ? matches : matches.slice(0, count)
    return { status: 'ok', total: matches.length, resources }
  })
}

/** Where the next page of an export starts: after this row, in the export's (kind, hlc, id) order. */
export interface FhirExportCursor {
  /** The list of types it walks ({@link exportedTypes}): a position in one list means nothing in another. */
  types: string
  kind: EntityKind
  hlc: string
  id: string
}

export type FhirExportResult =
  | { status: 'patient-not-found' }
  /** A cursor that does not name a row of this export: forged, or from another `_type` list. */
  | { status: 'cursor-invalid' }
  | { status: 'ok'; resources: FhirResource[]; next: FhirExportCursor | null }

/** Opaque to the client: base64url of the position, so it travels as one query or Parameters value. */
export function encodeExportCursor(cursor: FhirExportCursor): string {
  const { types, kind, hlc, id } = cursor
  return Buffer.from(JSON.stringify([types, kind, hlc, id]), 'utf8').toString('base64url')
}

/** The position a cursor names, or null when it is not one this server wrote. */
export function decodeExportCursor(raw: string): FhirExportCursor | null {
  if (raw.length === 0 || raw.length > 512) return null
  let value: unknown
  try {
    value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
  } catch {
    // Not base64url JSON: not a cursor of ours. The caller answers 400.
    return null
  }
  if (!Array.isArray(value) || value.length !== 4) return null
  const [types, kind, hlc, id] = value as unknown[]
  if (typeof types !== 'string') return null
  if (typeof kind !== 'string' || !(FHIR_EXPORT_KINDS as readonly string[]).includes(kind)) return null
  if (typeof hlc !== 'string' || hlc.length === 0 || hlc.length > 128) return null
  // Entity ids are UUID v4 (the push refuses any other), so a cursor's row is one too.
  if (typeof id !== 'string' || !isUuidV4(id)) return null
  return { types, kind: kind as EntityKind, hlc, id }
}

/** The types an export walks, in one order whatever the one they were asked in; all when none is. */
const exportedTypes = (types: readonly FhirReadResourceType[] | undefined): string =>
  FHIR_READ_RESOURCE_TYPES.filter((type) => !types?.length || types.includes(type)).join(',')

function exportKinds(types: readonly FhirReadResourceType[] | undefined): readonly EntityKind[] {
  if (!types?.length) return FHIR_EXPORT_KINDS
  const wanted = new Set(types.flatMap((type) => FHIR_SOURCE_KINDS[type]))
  return FHIR_EXPORT_KINDS.filter((kind) => wanted.has(kind))
}

/**
 * Synchronous NDJSON export, by pages of about {@link FHIR_BULK_EXPORT_MAX_RESOURCES} resources.
 * A page ends between two rows, so it may run over by the resources of its last row (the lines of
 * one prescription). `next` is where the following page starts, null on the last one; a last page
 * may be empty when the rows after a full page project to nothing.
 *
 * Rows are walked in (kind, updated HLC, id) order. A row changed between two pages moves after
 * the cursor and comes back on a later page, as it now is: nothing is skipped, a row may come twice.
 *
 * Whole site or named live patients. Journalled as `FhirBulkExport`, one row per patient the page
 * discloses (or each asked-for patient on a patient export), in the page's own transaction.
 */
export async function bulkExportFhirAudited(
  pool: pg.Pool,
  auth: FhirReadAuth,
  opts: {
    patientIds?: readonly string[]
    types?: readonly FhirReadResourceType[]
    after?: FhirExportCursor
    /** Tests only: the resources a page holds. */
    pageSize?: number
  },
): Promise<FhirExportResult> {
  const keyrings = requireKeyrings()
  const kinds = exportKinds(opts.types)
  const pageSize = opts.pageSize ?? FHIR_BULK_EXPORT_MAX_RESOURCES
  const after = opts.after ?? null
  const types = exportedTypes(opts.types)
  if (after && (after.types !== types || !kinds.includes(after.kind)))
    return { status: 'cursor-invalid' }
  const wantedTypes = opts.types?.length ? new Set<string>(opts.types) : null
  const patientIds = opts.patientIds?.length ? [...new Set(opts.patientIds)] : null
  return withTenant(pool, auth.siteId, async (client) => {
    const reader = await openReader(client, keyrings, auth.siteId)
    if (patientIds && !(await livePatientsExist(client, auth.siteId, patientIds))) {
      return { status: 'patient-not-found' }
    }
    const resources: FhirResource[] = []
    const disclosed = new Set<string>()
    // Held in an object: `take` moves both, and a closure's writes escape narrowing of a `let`.
    const at: { last: FhirExportCursor | null; next: FhirExportCursor | null } = {
      last: after,
      next: null,
    }
    const gate = await sensitiveEncounterGate(client, auth)

    let ctx: FhirProjectionContext = {}
    /** Project one row into the page; false when the page is full and this row starts the next. */
    const take = (row: StoredRow): boolean => {
      if (resources.length >= pageSize) {
        at.next = at.last
        return false
      }
      at.last = { types, kind: row.kind, hlc: row.hlc, id: row.id }
      if (hiddenAsSensitive(row, gate)) return true
      // No patient subject → cannot journal → does not leave.
      const subject = subjectIdOf(row.kind, row.id, row.payload)
      if (!subject) return true
      let included = false
      for (const resource of projectEntityToFhir(row.kind, row.payload, ctx)) {
        if (wantedTypes && !wantedTypes.has(resource.resourceType)) continue
        resources.push(resource)
        included = true
      }
      if (included) disclosed.add(subject)
      return true
    }

    if (patientIds) {
      const rows = await patientRows(client, reader, auth.siteId, patientIds, kinds)
      ctx = { supersededPrescriptionIds: supersededIn(rows) }
      const order = (kind: EntityKind) => kinds.indexOf(kind)
      const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
      const isAfter = (row: StoredRow): boolean =>
        !after ||
        (order(row.kind) - order(after.kind) || cmp(row.hlc, after.hlc) || cmp(row.id, after.id)) > 0
      for (const row of rows) {
        if (!isAfter(row)) continue
        if (!take(row)) break
      }
    } else {
      // Revisions may sort after the order they replace — load every supersedes link first.
      if (kinds.includes('Prescription')) {
        ctx = {
          supersededPrescriptionIds: await siteSupersededPrescriptions(client, reader, auth.siteId),
        }
      }
      // Keyset by kind. A LIMIT sized on the page would stop early when rows project to nothing.
      const first = after ? kinds.indexOf(after.kind) : 0
      walk: for (const kind of kinds.slice(first)) {
        let from: { hlc: string; id: string } | null = after?.kind === kind ? after : null
        for (;;) {
          const page: RawRow[] = (
            await client.query<RawRow>(
              `SELECT id, entity_type, updated_at_hlc, payload FROM entities
                WHERE site_id = $1 AND entity_type = $2 AND deleted_at IS NULL AND purged_at IS NULL
                  AND ($3::text IS NULL OR (updated_at_hlc, id) > ($3::text, $4::uuid))
                ORDER BY updated_at_hlc, id
                LIMIT ${KEYSET_PAGE}`,
              [auth.siteId, kind, from?.hlc ?? null, from?.id ?? null],
            )
          ).rows
          if (page.length === 0) break
          for (const row of await readRows(client, reader, auth.siteId, page)) {
            if (!take(row)) break walk
          }
          const tail = page[page.length - 1]
          from = { hlc: tail.updated_at_hlc, id: tail.id }
        }
      }
    }

    await journalDisclosure(
      client,
      auth,
      'FhirBulkExport',
      patientIds ?? disclosed,
      `fhir export ${patientIds ? 'patient' : 'site'} n=${resources.length} next=${at.next ? 'yes' : 'no'}`,
    )
    return { status: 'ok', resources, next: at.next }
  })
}
