/**
 * Re-apply the Art. 17 erasure ledger after a database restore.
 *
 * In the production image, which ships neither pnpm nor tsx: `node dist/sites/erasureLedgerReapplyCli.js`
 * (the compose invocation is in `infra/scripts/README.md`, § Restore — it runs AFTER the
 * attachments are restored). From a checkout: `pnpm --filter @kenelafia/sync-api
 * erasure-ledger:reapply`.
 *
 * Exit code is the operator contract: 0 only when every subject re-applied cleanly.
 */
import '@kenelafia/config/env/load'
import { createPool } from '../db/db.js'
import {
  erasureLedgerPath,
  reapplyErasureLedger,
  reapplyErasureLedgerExitCode,
} from './erasureLedger.js'
import { errorCode, errorName, log } from '../runtime/observability.js'

async function main(): Promise<void> {
  const path = erasureLedgerPath()
  if (!path) {
    log('error', 'erasure_ledger_path_missing', {
      note: 'set ERASURE_LEDGER_PATH or run under NODE_ENV=production with the default volume mount',
    })
    process.exit(1)
  }
  const pool = createPool()
  let result
  try {
    result = await reapplyErasureLedger(pool, path)
  } finally {
    await pool.end()
  }
  log('info', 'erasure_ledger_reapply_complete', {
    subjects: result.subjects,
    purgedEntities: result.purgedEntities,
    attachmentObjectsPurged: result.attachmentObjectsPurged,
    unreadableRows: result.unreadableRows,
    attachmentObjectsFailed: result.attachmentObjectsFailed,
    attachmentObjectsUnreachable: result.attachmentObjectsUnreachable,
    malformedLines: result.malformedLines,
  })
  process.exit(reapplyErasureLedgerExitCode(result))
}

main().catch((err) => {
  log('error', 'erasure_ledger_reapply_failed', { error: errorName(err), code: errorCode(err) })
  process.exit(1)
})
