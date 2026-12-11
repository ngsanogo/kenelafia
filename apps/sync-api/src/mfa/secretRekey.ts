/**
 * Rekey walk for TOTP field envelopes (same keyring as `access_audit.reason`). Omitting them would
 * lock out enrolled people when an old key generation is retired. Cursor exhaustion; unreadable
 * values counted not skipped; already-current values left alone (`payloadRekey.ts`).
 */
import type pg from 'pg'
import { type PayloadKeyring, decryptField, encryptField } from '../crypto/payloadCrypto.js'
import { errorCode, errorName, log } from '../runtime/observability.js'
import type { RekeyReport } from '../crypto/payloadRekey.js'
import { ECOSYSTEM_CRYPTO_SITE } from '../ecosystem/mfa.js'
import { PLATFORM_CRYPTO_SITE } from '../platform/mfa.js'

const BATCH = 200

interface FieldColumn {
  name: string
  /** Not on `currentPrefix`, after `cursor`, in cursor order. */
  page: (
    client: pg.PoolClient,
    siteId: string,
    currentPrefix: string,
    after: string | null,
  ) => Promise<{ cursor: string; value: string }[]>
  write: (client: pg.PoolClient, siteId: string, cursor: string, sealed: string) => Promise<void>
}

function facilityUserColumn(column: 'totp_secret_enc' | 'totp_pending_secret_enc'): FieldColumn {
  return {
    name: `facility_users.${column}`,
    page: async (client, siteId, currentPrefix, after) => {
      const { rows } = await client.query<{ user_id: string; value: string }>(
        `SELECT user_id::text AS user_id, ${column} AS value FROM facility_users
          WHERE site_id = $1 AND ${column} IS NOT NULL AND ${column} NOT LIKE $2
            AND ($3::uuid IS NULL OR user_id > $3::uuid)
          ORDER BY user_id
          LIMIT ${BATCH}`,
        [siteId, currentPrefix, after],
      )
      return rows.map((r) => ({ cursor: r.user_id, value: r.value }))
    },
    write: async (client, siteId, userId, sealed) => {
      await client.query(
        `UPDATE facility_users SET ${column} = $1 WHERE site_id = $2 AND user_id = $3`,
        [sealed, siteId, userId],
      )
    },
  }
}

const challengeColumn: FieldColumn = {
  name: 'mfa_challenges.pending_secret_enc',
  page: async (client, siteId, currentPrefix, after) => {
    const { rows } = await client.query<{ ticket_hash: string; value: string }>(
      `SELECT ticket_hash, pending_secret_enc AS value FROM mfa_challenges
        WHERE site_id = $1 AND pending_secret_enc IS NOT NULL AND pending_secret_enc NOT LIKE $2
          AND ($3::text IS NULL OR ticket_hash > $3::text)
        ORDER BY ticket_hash
        LIMIT ${BATCH}`,
      [siteId, currentPrefix, after],
    )
    return rows.map((r) => ({ cursor: r.ticket_hash, value: r.value }))
  },
  write: async (client, siteId, ticketHash, sealed) => {
    await client.query(
      `UPDATE mfa_challenges SET pending_secret_enc = $1 WHERE site_id = $2 AND ticket_hash = $3`,
      [sealed, siteId, ticketHash],
    )
  },
}

const MFA_COLUMNS: readonly FieldColumn[] = [
  facilityUserColumn('totp_secret_enc'),
  facilityUserColumn('totp_pending_secret_enc'),
  challengeColumn,
]

export const MFA_SECRET_COLUMNS: readonly string[] = MFA_COLUMNS.map((c) => c.name)

const PERSON_SECRET_COLUMNS = ['totp_secret_enc', 'totp_pending_secret_enc'] as const

export const PERSON_MFA_SECRET_COLUMNS: readonly string[] = [
  ...PERSON_SECRET_COLUMNS.map((c) => `persons.${c}`),
  'person_mfa_challenges.pending_secret_enc',
]

const PLATFORM_SECRET_COLUMNS = ['totp_secret_enc', 'totp_pending_secret_enc'] as const

export const PLATFORM_MFA_SECRET_COLUMNS: readonly string[] = [
  ...PLATFORM_SECRET_COLUMNS.map((c) => `platform_operators.${c}`),
  'platform_operator_mfa_challenges.pending_secret_enc',
]

/** Re-encrypt every facility second-factor secret of one site onto the current generation. */
export async function rekeyMfaSecrets(
  client: pg.PoolClient,
  keyring: PayloadKeyring,
  siteId: string,
): Promise<RekeyReport> {
  const report: RekeyReport = { converted: 0, alreadyCurrent: 0, unreadable: 0 }
  // Generation is a process integer — safe as a LIKE prefix (same as `access_audit.reason`).
  const currentPrefix = `v1.k${keyring.current.generation}:%`
  for (const column of MFA_COLUMNS) {
    let cursor: string | null = null
    for (;;) {
      const rows = await column.page(client, siteId, currentPrefix, cursor)
      if (rows.length === 0) break
      for (const row of rows) {
        try {
          const sealed = encryptField(keyring, siteId, decryptField(keyring, siteId, row.value))
          // Never write back an empty secret — count as unreadable.
          if (!sealed) throw new Error('second-factor secret decrypted to an empty value')
          await column.write(client, siteId, row.cursor, sealed)
          report.converted++
        } catch (err) {
          report.unreadable++
          log('warn', 'payload_rekey_row_unreadable', {
            column: column.name,
            error: errorName(err),
            code: errorCode(err),
          })
        }
      }
      cursor = rows[rows.length - 1].cursor
    }
  }
  return report
}

/**
 * Account-door TOTP secrets (keyed under synthetic site `ecosystem`, invisible to the per-site walk).
 * Once per rotation, on the owner connection.
 */
export async function rekeyPersonMfaSecrets(
  pool: pg.Pool,
  keyring: PayloadKeyring,
): Promise<RekeyReport> {
  const report: RekeyReport = { converted: 0, alreadyCurrent: 0, unreadable: 0 }
  const currentPrefix = `v1.k${keyring.current.generation}:%`
  for (const column of PERSON_SECRET_COLUMNS) {
    let after: string | null = null
    for (;;) {
      const page = await pool.query<{ id: string; value: string }>(
        `SELECT id::text AS id, ${column} AS value FROM persons
          WHERE ${column} IS NOT NULL AND ${column} NOT LIKE $1
            AND ($2::uuid IS NULL OR id > $2::uuid)
          ORDER BY id
          LIMIT ${BATCH}`,
        [currentPrefix, after],
      )
      const rows: { id: string; value: string }[] = page.rows
      if (rows.length === 0) break
      for (const row of rows) {
        try {
          const sealed = encryptField(
            keyring,
            ECOSYSTEM_CRYPTO_SITE,
            decryptField(keyring, ECOSYSTEM_CRYPTO_SITE, row.value),
          )
          if (!sealed) throw new Error('account second-factor secret decrypted to an empty value')
          await pool.query(`UPDATE persons SET ${column} = $1 WHERE id = $2`, [sealed, row.id])
          report.converted++
        } catch (err) {
          report.unreadable++
          log('warn', 'payload_rekey_row_unreadable', {
            column: `persons.${column}`,
            error: errorName(err),
            code: errorCode(err),
          })
        }
      }
      after = rows[rows.length - 1].id
    }
  }
  let ticketAfter: string | null = null
  for (;;) {
    const page = await pool.query<{ ticket_hash: string; value: string }>(
      `SELECT ticket_hash, pending_secret_enc AS value FROM person_mfa_challenges
        WHERE pending_secret_enc IS NOT NULL AND pending_secret_enc NOT LIKE $1
          AND ($2::text IS NULL OR ticket_hash > $2::text)
        ORDER BY ticket_hash
        LIMIT ${BATCH}`,
      [currentPrefix, ticketAfter],
    )
    const rows: { ticket_hash: string; value: string }[] = page.rows
    if (rows.length === 0) break
    for (const row of rows) {
      try {
        const sealed = encryptField(
          keyring,
          ECOSYSTEM_CRYPTO_SITE,
          decryptField(keyring, ECOSYSTEM_CRYPTO_SITE, row.value),
        )
        if (!sealed) throw new Error('account MFA ticket secret decrypted to an empty value')
        await pool.query(
          `UPDATE person_mfa_challenges SET pending_secret_enc = $1 WHERE ticket_hash = $2`,
          [sealed, row.ticket_hash],
        )
        report.converted++
      } catch (err) {
        report.unreadable++
        log('warn', 'payload_rekey_row_unreadable', {
          column: 'person_mfa_challenges.pending_secret_enc',
          error: errorName(err),
          code: errorCode(err),
        })
      }
    }
    ticketAfter = rows[rows.length - 1].ticket_hash
  }
  return report
}

/**
 * Platform-operator TOTP secrets (keyed under synthetic site `platform`, invisible to the per-site walk).
 * Once per rotation, on the owner connection.
 */
export async function rekeyPlatformOperatorMfaSecrets(
  pool: pg.Pool,
  keyring: PayloadKeyring,
): Promise<RekeyReport> {
  const report: RekeyReport = { converted: 0, alreadyCurrent: 0, unreadable: 0 }
  const currentPrefix = `v1.k${keyring.current.generation}:%`
  for (const column of PLATFORM_SECRET_COLUMNS) {
    let after: string | null = null
    for (;;) {
      const page = await pool.query<{ id: string; value: string }>(
        `SELECT id::text AS id, ${column} AS value FROM platform_operators
          WHERE ${column} IS NOT NULL AND ${column} NOT LIKE $1
            AND ($2::uuid IS NULL OR id > $2::uuid)
          ORDER BY id
          LIMIT ${BATCH}`,
        [currentPrefix, after],
      )
      const rows: { id: string; value: string }[] = page.rows
      if (rows.length === 0) break
      for (const row of rows) {
        try {
          const sealed = encryptField(
            keyring,
            PLATFORM_CRYPTO_SITE,
            decryptField(keyring, PLATFORM_CRYPTO_SITE, row.value),
          )
          if (!sealed) throw new Error('platform second-factor secret decrypted to an empty value')
          await pool.query(`UPDATE platform_operators SET ${column} = $1 WHERE id = $2`, [
            sealed,
            row.id,
          ])
          report.converted++
        } catch (err) {
          report.unreadable++
          log('warn', 'payload_rekey_row_unreadable', {
            column: `platform_operators.${column}`,
            error: errorName(err),
            code: errorCode(err),
          })
        }
      }
      after = rows[rows.length - 1].id
    }
  }
  let ticketAfter: string | null = null
  for (;;) {
    const page = await pool.query<{ ticket_hash: string; value: string }>(
      `SELECT ticket_hash, pending_secret_enc AS value FROM platform_operator_mfa_challenges
        WHERE pending_secret_enc IS NOT NULL AND pending_secret_enc NOT LIKE $1
          AND ($2::text IS NULL OR ticket_hash > $2::text)
        ORDER BY ticket_hash
        LIMIT ${BATCH}`,
      [currentPrefix, ticketAfter],
    )
    const rows: { ticket_hash: string; value: string }[] = page.rows
    if (rows.length === 0) break
    for (const row of rows) {
      try {
        const sealed = encryptField(
          keyring,
          PLATFORM_CRYPTO_SITE,
          decryptField(keyring, PLATFORM_CRYPTO_SITE, row.value),
        )
        if (!sealed) throw new Error('platform MFA ticket secret decrypted to an empty value')
        await pool.query(
          `UPDATE platform_operator_mfa_challenges SET pending_secret_enc = $1 WHERE ticket_hash = $2`,
          [sealed, row.ticket_hash],
        )
        report.converted++
      } catch (err) {
        report.unreadable++
        log('warn', 'payload_rekey_row_unreadable', {
          column: 'platform_operator_mfa_challenges.pending_secret_enc',
          error: errorName(err),
          code: errorCode(err),
        })
      }
    }
    ticketAfter = rows[rows.length - 1].ticket_hash
  }
  return report
}
