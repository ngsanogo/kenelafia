/**
 * Lazy re-encryption of at-rest data onto the current key generation.
 *
 * Rotation is not a moment, it is an interval. The service starts writing generation `n+1` as soon
 * as the operator moves `SYNC_PAYLOAD_SECRET`; this walk then converts what is already stored,
 * batch by batch, while the API keeps serving. Nothing here needs a maintenance window: reads
 * accept both generations for as long as the old secret stays in the keyring.
 *
 * Three properties are load-bearing, and each one is the opposite of a mistake this repository has
 * already paid for:
 *
 * - **It walks to exhaustion by cursor, not by predicate.** A `LIMIT` with no loop is a fail-open
 *   dressed as a query: it examines an arbitrary slice and reports
 *   success. The cursor also survives a row that cannot be decrypted, which a
 *   "keep selecting stale rows until none remain" loop would revisit forever.
 * - **An unreadable row is counted and surfaced, never skipped quietly.** `catch → null` turns a
 *   decryption failure into "there was nothing to convert". A rotation that silently leaves rows
 *   behind is worse than one that refuses: the operator retires the old secret believing the job
 *   is done.
 * - **It is idempotent.** A row already on the current generation is left untouched, so a second
 *   run converts nothing and a run interrupted halfway resumes rather than restarts.
 */
import type pg from 'pg'
import {
  SERVER_ENC_MARKER,
  type PayloadKeyring,
  type PayloadVault,
  type ServerEncEnvelope,
  decryptField,
  decryptPayload,
  encryptField,
  encryptPayload,
  isEncryptedEnvelope,
} from './payloadCrypto.js'
import { errorCode, errorName, log } from '../runtime/observability.js'
import { asIdentityRole } from './identityVault.js'
import {
  MFA_SECRET_COLUMNS,
  PERSON_MFA_SECRET_COLUMNS,
  PLATFORM_MFA_SECRET_COLUMNS,
  rekeyMfaSecrets,
  rekeyPersonMfaSecrets,
  rekeyPlatformOperatorMfaSecrets,
} from '../mfa/secretRekey.js'
import { ECOSYSTEM_CRYPTO_SITE } from '../ecosystem/mfa.js'

/**
 * Rows per batch. Each batch runs inside the caller's transaction: small enough that a concurrent
 * write never queues behind the walk for long, large enough that a site of a few hundred thousand
 * rows does not pay a round trip per record.
 */
export const REKEY_BATCH = 200

export interface RekeyReport {
  /** Rows rewritten onto the current generation. */
  converted: number
  /** Rows examined and left as they were — already current. */
  alreadyCurrent: number
  /**
   * Rows that could not be decrypted with any generation in the keyring.
   *
   * Never zero-by-omission: a non-zero count means the rotation did NOT finish, whatever
   * `converted` says, and the old secret must stay in the keyring.
   */
  unreadable: number
}

function emptyRekeyReport(): RekeyReport {
  return { converted: 0, alreadyCurrent: 0, unreadable: 0 }
}

function merge(into: RekeyReport, from: RekeyReport): RekeyReport {
  return {
    converted: into.converted + from.converted,
    alreadyCurrent: into.alreadyCurrent + from.alreadyCurrent,
    unreadable: into.unreadable + from.unreadable,
  }
}

/** Generation of a stored JSONB payload, or `null` when it is not a readable envelope at all. */
function storedGeneration(payload: Record<string, unknown>): number | null {
  if (!isEncryptedEnvelope(payload)) return null
  return (payload[SERVER_ENC_MARKER] as ServerEncEnvelope).k
}

/** One row of a JSONB payload column, paired with whatever identifies it for paging and update. */
interface SealedRow<Cursor> {
  cursor: Cursor
  payload: Record<string, unknown>
}

/**
 * Re-encrypt one JSONB payload column, walking a whole site to exhaustion.
 *
 * The cursor is a type parameter rather than a string because the two tables key differently —
 * `entities` on `(entity_type, id)`, `sync_review` on `change_id`. Flattening both into one
 * interpolated key list is the kind of cleverness that reads fine and paginates wrong.
 */
async function rekeySealedColumn<Cursor>(
  keyring: PayloadKeyring,
  siteId: string,
  column: string,
  fetchPage: (after: Cursor | null) => Promise<SealedRow<Cursor>[]>,
  update: (cursor: Cursor, sealed: Record<string, unknown>) => Promise<void>,
  vault: PayloadVault = 'clinical',
): Promise<RekeyReport> {
  const report = emptyRekeyReport()
  let cursor: Cursor | null = null

  for (;;) {
    const page: SealedRow<Cursor>[] = await fetchPage(cursor)
    if (page.length === 0) break

    for (const row of page) {
      if (storedGeneration(row.payload) === keyring.current.generation) {
        report.alreadyCurrent++
        continue
      }
      try {
        // `encryptPayload` refuses to wrap an envelope twice, so it is handed the CLEARTEXT: the
        // row is opened with whichever generation sealed it, and sealed again with the current one.
        const clear = decryptPayload(keyring, siteId, row.payload, vault)
        await update(row.cursor, encryptPayload(keyring, siteId, clear, vault))
        report.converted++
      } catch (err) {
        report.unreadable++
        log('warn', 'payload_rekey_row_unreadable', {
          column,
          error: errorName(err),
          code: errorCode(err),
        })
      }
    }
    cursor = page[page.length - 1].cursor
  }
  return report
}

interface EntityCursor {
  entityType: string
  id: string
}

/** Re-encrypt `entities.payload` for one site. */
async function rekeyEntities(
  client: pg.PoolClient,
  keyring: PayloadKeyring,
  siteId: string,
): Promise<RekeyReport> {
  return rekeySealedColumn<EntityCursor>(
    keyring,
    siteId,
    'entities.payload',
    async (after) => {
      // The composite key is compared as one ordered pair, so a page boundary cannot fall between
      // two rows sharing an `entity_type` and skip the remainder of that type.
      const { rows } = await client.query<{
        entity_type: string
        id: string
        payload: Record<string, unknown>
      }>(
        `SELECT entity_type, id, payload FROM entities
         WHERE site_id = $1
           AND ($2::text IS NULL OR (entity_type, id) > ($2::text, $3::uuid))
         ORDER BY entity_type, id
         LIMIT ${REKEY_BATCH}`,
        [siteId, after?.entityType ?? null, after?.id ?? null],
      )
      return rows.map((r) => ({
        cursor: { entityType: r.entity_type, id: r.id },
        payload: r.payload,
      }))
    },
    async (cursor, sealed) => {
      await client.query(
        `UPDATE entities SET payload = $1 WHERE site_id = $2 AND entity_type = $3 AND id = $4`,
        [JSON.stringify(sealed), siteId, cursor.entityType, cursor.id],
      )
    },
  )
}

/** Re-encrypt `sync_review.payload` for one site. */
async function rekeySyncReview(
  client: pg.PoolClient,
  keyring: PayloadKeyring,
  siteId: string,
): Promise<RekeyReport> {
  return rekeySealedColumn<string>(
    keyring,
    siteId,
    'sync_review.payload',
    async (after) => {
      const { rows } = await client.query<{ change_id: string; payload: Record<string, unknown> }>(
        `SELECT change_id, payload FROM sync_review
         WHERE site_id = $1 AND ($2::uuid IS NULL OR change_id > $2::uuid)
         ORDER BY change_id
         LIMIT ${REKEY_BATCH}`,
        [siteId, after],
      )
      return rows.map((r) => ({ cursor: r.change_id, payload: r.payload }))
    },
    async (changeId, sealed) => {
      await client.query(`UPDATE sync_review SET payload = $1 WHERE site_id = $2 AND change_id = $3`, [
        JSON.stringify(sealed),
        siteId,
        changeId,
      ])
    },
  )
}

/**
 * Re-encrypt `access_audit.reason` for one site.
 *
 * The schema grants exactly the permission this needs — `UPDATE (reason)`, restricted to rows
 * that already carry one — so a rotation cannot become a way to rewrite the journal.
 */
async function rekeyAccessAuditReasons(
  client: pg.PoolClient,
  keyring: PayloadKeyring,
  siteId: string,
): Promise<RekeyReport> {
  const report = emptyRekeyReport()
  // Filtered in SQL by prefix rather than by decrypting every row: after the first run the
  // already-current rows are the overwhelming majority of a two-year journal. The generation is an
  // integer this process holds, never operator text, so it cannot carry a LIKE metacharacter.
  const currentPrefix = `v1.k${keyring.current.generation}:%`

  // Extracted, with an explicit return type, rather than inlined: the cursor is derived from the
  // page and the page's query reads the cursor, and TypeScript reports that round trip as a
  // circular initializer — then silently widens the rows to `any`, which is worse than the error
  // (the same shape `entityPurge.ts` documents).
  const fetchPage = async (after: string | null): Promise<{ id: string; reason: string }[]> => {
    const { rows } = await client.query<{ id: string; reason: string }>(
      `SELECT id, reason FROM access_audit
       WHERE site_id = $1
         AND reason IS NOT NULL
         AND reason NOT LIKE $2
         AND ($3::uuid IS NULL OR id > $3::uuid)
       ORDER BY id
       LIMIT ${REKEY_BATCH}`,
      [siteId, currentPrefix, after],
    )
    return rows
  }

  let cursor: string | null = null
  for (;;) {
    const rows = await fetchPage(cursor)
    if (rows.length === 0) break

    for (const row of rows) {
      try {
        const clear = decryptField(keyring, siteId, row.reason)
        await client.query(`UPDATE access_audit SET reason = $1 WHERE site_id = $2 AND id = $3`, [
          encryptField(keyring, siteId, clear),
          siteId,
          row.id,
        ])
        report.converted++
      } catch (err) {
        report.unreadable++
        log('warn', 'payload_rekey_row_unreadable', {
          column: 'access_audit.reason',
          error: errorName(err),
          code: errorCode(err),
        })
      }
    }
    cursor = rows[rows.length - 1].id
  }
  return report
}

/**
 * Re-encrypt `facility_webhooks.secret_enc` for one site.
 *
 * The HMAC secret of every webhook is sealed with the same field envelope as an audit reason. Left
 * out of this walk, retiring the previous key generation would have made every webhook secret
 * unreadable, and delivery to every receiver would have stopped at once. A handful of rows per
 * site, so one query reads them all; the prefix filter skips the ones already current.
 */
async function rekeyWebhookSecrets(
  client: pg.PoolClient,
  keyring: PayloadKeyring,
  siteId: string,
): Promise<RekeyReport> {
  const report = emptyRekeyReport()
  const { rows } = await client.query<{ webhook_id: string; secret_enc: string }>(
    `SELECT webhook_id, secret_enc FROM facility_webhooks
      WHERE site_id = $1 AND secret_enc NOT LIKE $2
      ORDER BY webhook_id`,
    [siteId, `v1.k${keyring.current.generation}:%`],
  )
  for (const row of rows) {
    try {
      const clear = decryptField(keyring, siteId, row.secret_enc)
      await client.query(
        `UPDATE facility_webhooks SET secret_enc = $1 WHERE site_id = $2 AND webhook_id = $3`,
        [encryptField(keyring, siteId, clear), siteId, row.webhook_id],
      )
      report.converted++
    } catch (err) {
      report.unreadable++
      log('warn', 'payload_rekey_row_unreadable', {
        column: 'facility_webhooks.secret_enc',
        error: errorName(err),
        code: errorCode(err),
      })
    }
  }
  return report
}

/**
 * One sealed text column (a `v1.k<n>:…` field envelope), paged by a text cursor.
 *
 * `page` returns the rows whose value is NOT already on `currentPrefix`, after `after`, in cursor
 * order; each row names the site id its envelope was sealed under, because the account-plane
 * columns are keyed by a site that is not the walk's (`ecosystem/mfa.ts`).
 */
interface FieldPageRow {
  cursor: string
  value: string
  cryptoSite: string
}

async function rekeyFieldColumn(
  keyring: PayloadKeyring,
  column: string,
  page: (currentPrefix: string, after: string | null) => Promise<FieldPageRow[]>,
  write: (cursor: string, sealed: string) => Promise<void>,
): Promise<RekeyReport> {
  const report = emptyRekeyReport()
  // Filtered by prefix in SQL: the generation is an integer this process holds, never operator
  // text, so it cannot carry a LIKE metacharacter.
  const currentPrefix = `v1.k${keyring.current.generation}:%`
  let cursor: string | null = null
  for (;;) {
    const rows: FieldPageRow[] = await page(currentPrefix, cursor)
    if (rows.length === 0) break
    for (const row of rows) {
      try {
        const clear = decryptField(keyring, row.cryptoSite, row.value)
        const sealed = encryptField(keyring, row.cryptoSite, clear)
        // An empty value is not a value: counted as unreadable rather than written back blank.
        if (!sealed) throw new Error('sealed field decrypted to an empty value')
        await write(row.cursor, sealed)
        report.converted++
      } catch (err) {
        report.unreadable++
        log('warn', 'payload_rekey_row_unreadable', {
          column,
          error: errorName(err),
          code: errorCode(err),
        })
      }
    }
    cursor = rows[rows.length - 1].cursor
  }
  return report
}

/**
 * Re-encrypt `online_bookings.identity_enc` for one site.
 *
 * The name, phone and birth date of every patient who booked online. Left out of the walk, retiring
 * the previous generation made every booking not yet imported unreadable: the desk could no longer
 * attach it to a chart, and nothing else holds who booked.
 */
async function rekeyOnlineBookingIdentities(
  client: pg.PoolClient,
  keyring: PayloadKeyring,
  siteId: string,
): Promise<RekeyReport> {
  return rekeyFieldColumn(
    keyring,
    'online_bookings.identity_enc',
    async (currentPrefix, after) => {
      const { rows } = await client.query<{ id: string; value: string }>(
        `SELECT id::text AS id, identity_enc AS value FROM online_bookings
          WHERE site_id = $1 AND identity_enc NOT LIKE $2
            AND ($3::uuid IS NULL OR id > $3::uuid)
          ORDER BY id
          LIMIT ${REKEY_BATCH}`,
        [siteId, currentPrefix, after],
      )
      return rows.map((r) => ({ cursor: r.id, value: r.value, cryptoSite: siteId }))
    },
    async (id, sealed) => {
      await client.query(`UPDATE online_bookings SET identity_enc = $1 WHERE site_id = $2 AND id = $3`, [
        sealed,
        siteId,
        id,
      ])
    },
  )
}

/**
 * Re-encrypt `online_bookings.manage_token_enc`: the patient's manage-link token, which
 * every text message about the booking carries. Unreadable, the messages would leave without it.
 */
async function rekeyManageTokens(
  client: pg.PoolClient,
  keyring: PayloadKeyring,
  siteId: string,
): Promise<RekeyReport> {
  return rekeyFieldColumn(
    keyring,
    'online_bookings.manage_token_enc',
    async (currentPrefix, after) => {
      const { rows } = await client.query<{ id: string; value: string }>(
        `SELECT id::text AS id, manage_token_enc AS value FROM online_bookings
          WHERE site_id = $1 AND manage_token_enc IS NOT NULL AND manage_token_enc NOT LIKE $2
            AND ($3::uuid IS NULL OR id > $3::uuid)
          ORDER BY id
          LIMIT ${REKEY_BATCH}`,
        [siteId, currentPrefix, after],
      )
      return rows.map((r) => ({ cursor: r.id, value: r.value, cryptoSite: siteId }))
    },
    async (id, sealed) => {
      await client.query(
        `UPDATE online_bookings SET manage_token_enc = $1 WHERE site_id = $2 AND id = $3`,
        [sealed, siteId, id],
      )
    },
  )
}

/**
 * Re-encrypt `sms_messages.to_enc`: the number each planned message goes to. Left out,
 * retiring the previous secret would silence every reminder already planned.
 */
async function rekeySmsNumbers(
  client: pg.PoolClient,
  keyring: PayloadKeyring,
  siteId: string,
): Promise<RekeyReport> {
  return rekeyFieldColumn(
    keyring,
    'sms_messages.to_enc',
    async (currentPrefix, after) => {
      const { rows } = await client.query<{ id: string; value: string }>(
        `SELECT id::text AS id, to_enc AS value FROM sms_messages
          WHERE site_id = $1 AND to_enc NOT LIKE $2
            AND ($3::uuid IS NULL OR id > $3::uuid)
          ORDER BY id
          LIMIT ${REKEY_BATCH}`,
        [siteId, currentPrefix, after],
      )
      return rows.map((r) => ({ cursor: r.id, value: r.value, cryptoSite: siteId }))
    },
    async (id, sealed) => {
      await client.query(`UPDATE sms_messages SET to_enc = $1 WHERE site_id = $2 AND id = $3`, [
        sealed,
        siteId,
        id,
      ])
    },
  )
}

/**
 * Re-encrypt `chart_access_requests.reason_enc`: the clinician's motive, keyed by
 * the request's own site. The table is account plane — the tenant role has no grant on it — so it
 * is walked once per run on the owner connection, beside the account's second-factor secrets.
 */
async function rekeyAccessRequestReasons(pool: pg.Pool, keyring: PayloadKeyring): Promise<RekeyReport> {
  return rekeyFieldColumn(
    keyring,
    'chart_access_requests.reason_enc',
    async (currentPrefix, after) => {
      const { rows } = await pool.query<{ id: string; site_id: string; value: string }>(
        `SELECT id::text AS id, site_id, reason_enc AS value FROM chart_access_requests
          WHERE reason_enc IS NOT NULL AND reason_enc NOT LIKE $1
            AND ($2::uuid IS NULL OR id > $2::uuid)
          ORDER BY id
          LIMIT ${REKEY_BATCH}`,
        [currentPrefix, after],
      )
      return rows.map((r) => ({ cursor: r.id, value: r.value, cryptoSite: r.site_id }))
    },
    async (id, sealed) => {
      await pool.query(`UPDATE chart_access_requests SET reason_enc = $1 WHERE id = $2`, [sealed, id])
    },
  )
}

/**
 * Re-encrypt `person_profiles.identity_enc`: the names, birth dates and numbers of the
 * people an account books for, sealed under the account plane's synthetic site.
 */
async function rekeyAccountProfiles(pool: pg.Pool, keyring: PayloadKeyring): Promise<RekeyReport> {
  return rekeyFieldColumn(
    keyring,
    'person_profiles.identity_enc',
    async (currentPrefix, after) => {
      const { rows } = await pool.query<{ id: string; value: string }>(
        `SELECT id::text AS id, identity_enc AS value FROM person_profiles
          WHERE identity_enc NOT LIKE $1 AND ($2::uuid IS NULL OR id > $2::uuid)
          ORDER BY id
          LIMIT ${REKEY_BATCH}`,
        [currentPrefix, after],
      )
      return rows.map((r) => ({ cursor: r.id, value: r.value, cryptoSite: ECOSYSTEM_CRYPTO_SITE }))
    },
    async (id, sealed) => {
      await pool.query(`UPDATE person_profiles SET identity_enc = $1 WHERE id = $2`, [sealed, id])
    },
  )
}

/**
 * Re-encrypt `identity.patient_identity.payload` for one site, under the IDENTITY keyring
 * (`SYNC_IDENTITY_SECRET`). The vault is reachable only as the identity role
 * (`asIdentityRole`), inside the site's tenant transaction, so forced RLS still
 * confines the walk to this facility. Left out, retiring the previous identity secret would have
 * made every patient's name, birth date and contacts unreadable.
 */
async function rekeyPatientIdentities(
  client: pg.PoolClient,
  identityKeyring: PayloadKeyring,
  siteId: string,
): Promise<RekeyReport> {
  return rekeySealedColumn<string>(
    identityKeyring,
    siteId,
    'identity.patient_identity.payload',
    async (after) => {
      const { rows } = await asIdentityRole(client, () =>
        client.query<{ patient_id: string; payload: Record<string, unknown> }>(
          `SELECT patient_id, payload FROM identity.patient_identity
            WHERE site_id = $1 AND ($2::uuid IS NULL OR patient_id > $2::uuid)
            ORDER BY patient_id
            LIMIT ${REKEY_BATCH}`,
          [siteId, after],
        ),
      )
      return rows.map((r) => ({ cursor: r.patient_id, payload: r.payload }))
    },
    async (patientId, sealed) => {
      await asIdentityRole(client, () =>
        client.query(
          `UPDATE identity.patient_identity SET payload = $1 WHERE site_id = $2 AND patient_id = $3`,
          [JSON.stringify(sealed), siteId, patientId],
        ),
      )
    },
    'identity',
  )
}

/** A walk over one or more sealed columns, named so the coverage guard can read what it covers. */
interface ColumnWalk<Walk> {
  /** `table.column` of every sealed column the walk re-encrypts. */
  readonly columns: readonly string[]
  readonly walk: Walk
}

type SiteWalk = (client: pg.PoolClient, keyring: PayloadKeyring, siteId: string) => Promise<RekeyReport>
type AccountWalk = (pool: pg.Pool, keyring: PayloadKeyring) => Promise<RekeyReport>

/**
 * Every sealed column that belongs to one facility, walked under that facility's tenant.
 *
 * The list IS the walk: `rekeySite` iterates it, and `payloadRekey.coverage.test.ts` holds it to
 * every column the code seals (`encryptField` / `encryptPayload`) — a column written sealed and
 * missing here would become unreadable the day the previous secret is retired.
 */
const SITE_WALKS: readonly ColumnWalk<SiteWalk>[] = [
  { columns: ['entities.payload'], walk: rekeyEntities },
  { columns: ['sync_review.payload'], walk: rekeySyncReview },
  { columns: ['access_audit.reason'], walk: rekeyAccessAuditReasons },
  { columns: MFA_SECRET_COLUMNS, walk: rekeyMfaSecrets },
  { columns: ['facility_webhooks.secret_enc'], walk: rekeyWebhookSecrets },
  { columns: ['online_bookings.identity_enc'], walk: rekeyOnlineBookingIdentities },
  { columns: ['online_bookings.manage_token_enc'], walk: rekeyManageTokens },
  { columns: ['sms_messages.to_enc'], walk: rekeySmsNumbers },
]

/**
 * Sealed columns of the account plane: no tenant names them, so they are walked once
 * per run on the owner connection, outside every facility walk.
 */
const ACCOUNT_WALKS: readonly ColumnWalk<AccountWalk>[] = [
  { columns: PERSON_MFA_SECRET_COLUMNS, walk: rekeyPersonMfaSecrets },
  { columns: PLATFORM_MFA_SECRET_COLUMNS, walk: rekeyPlatformOperatorMfaSecrets },
  { columns: ['chart_access_requests.reason_enc'], walk: rekeyAccessRequestReasons },
  { columns: ['person_profiles.identity_enc'], walk: rekeyAccountProfiles },
]

/**
 * Sealed columns of one facility under the IDENTITY keyring: walked under the site's
 * tenant like {@link SITE_WALKS}, with `SYNC_IDENTITY_SECRET`'s keyring instead of the payload's.
 * The two secrets rotate independently; a walk on a keyring that did not move converts nothing.
 */
const IDENTITY_WALKS: readonly ColumnWalk<SiteWalk>[] = [
  { columns: ['identity.patient_identity.payload'], walk: rekeyPatientIdentities },
]

/** Every sealed column a facility walk covers, as `table.column`. */
export const SITE_REKEYED_COLUMNS: readonly string[] = SITE_WALKS.flatMap((w) => w.columns)

/** Every column the identity-keyring walk covers, as `schema.table.column`. */
export const IDENTITY_REKEYED_COLUMNS: readonly string[] = IDENTITY_WALKS.flatMap((w) => w.columns)

/** Every sealed column the account-plane walk covers, as `table.column`. */
export const ACCOUNT_REKEYED_COLUMNS: readonly string[] = ACCOUNT_WALKS.flatMap((w) => w.columns)

/** Re-encrypt every at-rest column of one site onto the current generation. */
export async function rekeySite(
  client: pg.PoolClient,
  keyring: PayloadKeyring,
  siteId: string,
): Promise<RekeyReport> {
  let report = emptyRekeyReport()
  for (const { walk } of SITE_WALKS) report = merge(report, await walk(client, keyring, siteId))
  return report
}

/** Re-encrypt one site's identity vault onto the identity keyring's current generation. */
export async function rekeySiteIdentity(
  client: pg.PoolClient,
  identityKeyring: PayloadKeyring,
  siteId: string,
): Promise<RekeyReport> {
  let report = emptyRekeyReport()
  for (const { walk } of IDENTITY_WALKS) {
    report = merge(report, await walk(client, identityKeyring, siteId))
  }
  return report
}

/** Re-encrypt every account-plane column onto the current generation (owner connection). */
export async function rekeyAccountPlane(pool: pg.Pool, keyring: PayloadKeyring): Promise<RekeyReport> {
  let report = emptyRekeyReport()
  for (const { walk } of ACCOUNT_WALKS) report = merge(report, await walk(pool, keyring))
  return report
}
