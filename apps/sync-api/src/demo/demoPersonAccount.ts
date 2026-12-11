/**
 * Demo patient person account for `/pro/compte` in `pnpm demo`. Direct `hashPassword` INSERT (not
 * `registerPerson` / HIBP); chart link comes later once the Patient UUID exists after sync.
 * Only while `demoSecretsAccepted`.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { hashPassword, normalizeAccountLogin } from '@kenelafia/api-contract'
import { isUniqueViolation } from '../db/db.js'
import { log } from '../runtime/observability.js'

/** Synthetic patient-account credentials (same password family as staff). */
export const DEMO_PERSON_ACCOUNT = {
  login: 'aissata',
  displayName: 'Aïssata Konaté',
  /** Must match `DEMO_CREDENTIALS.password` on the web demo config. */
  password: 'DemoClinic2024!',
} as const

/** Idempotent person row; no chart link (browser seed mints the Patient UUID). */
export async function ensureDemoPersonAccount(pool: pg.Pool): Promise<void> {
  const login = normalizeAccountLogin(DEMO_PERSON_ACCOUNT.login)
  if (!login) throw new Error('DEMO_PERSON_ACCOUNT.login is not a valid account login.')

  const existing = await pool.query('SELECT 1 FROM persons WHERE login = $1', [login])
  if (existing.rowCount) return

  const passwordHash = await hashPassword(DEMO_PERSON_ACCOUNT.password)
  try {
    await pool.query(
      `INSERT INTO persons (id, login, display_name, password_hash) VALUES ($1, $2, $3, $4)`,
      [randomUUID(), login, DEMO_PERSON_ACCOUNT.displayName, JSON.stringify(passwordHash)],
    )
  } catch (err) {
    // Concurrent demo boots — another process won the race.
    if (isUniqueViolation(err, 'persons_login_key')) return
    throw err
  }
  log('info', 'demo_person_account_provisioned', { login })
}
