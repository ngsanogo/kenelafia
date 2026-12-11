/**
 * `pnpm --filter @kenelafia/sync-api rekey` — convert stored data onto the current key generation.
 *
 * Run it AFTER moving `SYNC_PAYLOAD_SECRET` to the new secret, raising
 * `SYNC_PAYLOAD_KEY_GENERATION`, and listing the outgoing secret in
 * `SYNC_PAYLOAD_SECRET_PREVIOUS` — or the same three moves on `SYNC_IDENTITY_SECRET`, whose walk
 * re-encrypts the identity vault. Both walks run every time: the one whose keyring did
 * not move finds every row current. The API keeps serving throughout: it already writes the new
 * generation and reads both. See docs/runbooks/key-rotation.md.
 *
 * Exit code is the contract, because an operator following an incident runbook reads that and not
 * the log: 0 only when every row of every site is on the current generation. A row that could not
 * be decrypted exits 1 — the old secret must stay in the keyring, and the rotation is not finished.
 *
 * This module is the thin CLI wrapper; the site-walk and the exit-code contract live in
 * `rekeyRun.ts`, which has no import-time side effects and therefore carries the unit tests.
 */
import '@kenelafia/config/env/load'
import { createPool } from '../db/db.js'
import { requireIdentityKeyring, requirePayloadKeyring } from '../config.js'
import { rekeyAllSiteIdentities, rekeyAllSites, rekeyExitCode, type RekeyTotals } from './rekeyRun.js'
import { errorCode, errorName, log } from '../runtime/observability.js'

async function main(): Promise<void> {
  const keyring = requirePayloadKeyring()
  const identityKeyring = requireIdentityKeyring()
  const pool = createPool()
  let totals: RekeyTotals
  try {
    const payload = await rekeyAllSites(pool, keyring)
    const identity = await rekeyAllSiteIdentities(pool, identityKeyring)
    totals = {
      converted: payload.converted + identity.converted,
      unreadable: payload.unreadable + identity.unreadable,
    }
  } finally {
    await pool.end()
  }

  if (totals.unreadable > 0) {
    log('error', 'payload_rekey_incomplete', {
      converted: totals.converted,
      unreadable: totals.unreadable,
      note: 'rows could not be decrypted with any generation in the keyring — KEEP the previous secret and investigate before retiring it',
    })
    process.exit(rekeyExitCode(totals))
  }
  log('info', 'payload_rekey_complete', { converted: totals.converted })
}

main().catch((err) => {
  // Name only: a failure here can quote a row value.
  log('error', 'payload_rekey_failed', { error: errorName(err), code: errorCode(err) })
  process.exit(1)
})
