import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  accountPasswordIssue,
  hashPassword,
  parsePasswordHash,
  PLATFORM_OPERATOR_MIN_PASSWORD_LENGTH,
  verifyPassword,
} from '@kenelafia/api-contract'
import { readSecretEnv } from '../crypto/secretEnv.js'
import { log } from '../runtime/observability.js'
import { refusePublicSecret } from '../runtime/runtimeConfig.js'

/** Exported for unit tests that assert the seed policy without touching the database. */
export function requirePlatformOperatorCredentials(): { username: string; password: string } {
  const username = process.env.PLATFORM_OPERATOR_USERNAME?.trim()
  // Through `readSecretEnv`, so `PLATFORM_OPERATOR_PASSWORD_FILE` can keep the credential of the
  // highest-privilege account in the system OUT of the process environment — off `docker inspect`,
  // off `/proc/<pid>/environ`, off every child that inherits env. The mechanism already existed
  // and this call site was the one still reading a bare `process.env`.
  const password = readSecretEnv('PLATFORM_OPERATOR_PASSWORD')?.trim()
  if (!username) {
    throw new Error('PLATFORM_OPERATOR_USERNAME must be set. Refusing to invent "platform".')
  }
  // Stricter floor than caregiver `MIN_PASSWORD_LENGTH`, then the same letter/digit/blocklist/
  // breached checks as facility bootstrap — length-only used to let `aaaaaaaaaaaaaaaa` through.
  if (!password || password.length < PLATFORM_OPERATOR_MIN_PASSWORD_LENGTH) {
    throw new Error(
      `PLATFORM_OPERATOR_PASSWORD must be set (min ${PLATFORM_OPERATOR_MIN_PASSWORD_LENGTH} chars). Refusing to start without a platform operator.`,
    )
  }
  const issue = accountPasswordIssue(password)
  if (issue) {
    throw new Error(
      `PLATFORM_OPERATOR_PASSWORD rejected (${issue}). Use a long password with a letter and a digit, not a repeated or breached pattern.`,
    )
  }
  // A placeholder or a committed demo value is not the credential of the highest-privilege account.
  refusePublicSecret('PLATFORM_OPERATOR_PASSWORD', password)
  return { username, password }
}

/**
 * Idempotent bootstrap: ensures the configured platform operator EXISTS, seeded from the env password.
 * Uses ON CONFLICT on insert so concurrent startups (tsx watch, parallel tests) never log PG errors.
 * An operator that already exists is never modified — the env value is a bootstrap seed, not the
 * source of truth (see the comment at the end). What it does is SAY which of three states it found.
 */
export async function ensurePlatformOperator(pool: pg.Pool): Promise<void> {
  const { username, password } = requirePlatformOperatorCredentials()
  const normalized = username.toLowerCase()
  const result = await pool.query(
    `INSERT INTO platform_operators (id, username, password_hash)
     VALUES ($1, $2, $3)
     ON CONFLICT (username) DO NOTHING`,
    [randomUUID(), normalized, JSON.stringify(await hashPassword(password))],
  )
  if ((result.rowCount ?? 0) > 0) {
    log('info', 'platform_operator_bootstrapped', { username })
    return
  }

  const existing = await pool.query<{ password_hash: unknown }>(
    `SELECT password_hash FROM platform_operators WHERE LOWER(username) = $1`,
    [normalized],
  )
  const stored = parsePasswordHash(existing.rows[0]?.password_hash)
  if (!stored) {
    // NOT a rotation: the stored hash is malformed or below this runtime's KDF floor, so NO
    // password can sign in — `platformLogin` refuses it and every attempt counts toward lockout.
    // A hash seeded under Vitest's fast KDF in a database `pnpm dev` shares is exactly such a case;
    // naming it distinctly from "rotated out of env" saves the reader from chasing a password that
    // does not exist. Still untouched (a credential is never rewritten at boot).
    log('warn', 'platform_operator_stored_hash_unusable', {
      username,
      note: 'stored hash is malformed or below the KDF floor — no password can sign in; re-seed the account deliberately',
    })
    return
  }
  if (await verifyPassword(password, stored)) {
    // The env value is still the live credential. Say so loudly: it means the account has never
    // been rotated away from the value sitting in `.env.prod`, next to the database.
    log('warn', 'platform_operator_password_is_still_the_env_seed', { username })
    return
  }

  // DELIBERATELY NOT an UPDATE. `ensurePlatformOperator` runs at EVERY startup, so overwriting here
  // made the environment variable the permanent source of truth: any rotation performed through
  // another path was silently reverted on the next container restart, with only an `info` line to
  // show for it. The env value is a BOOTSTRAP SEED — it creates the account and nothing more.
  //
  // Fail-closed on the remaining case: the stored hash differs from the seed, which is exactly what a
  // rotated password looks like. Refusing to touch it is correct; saying nothing would not be.
  log('info', 'platform_operator_password_rotated_out_of_env', {
    username,
    note: 'stored credential differs from the env seed — left untouched, sign in with the rotated password',
  })
}
