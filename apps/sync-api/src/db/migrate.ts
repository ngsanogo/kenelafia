import '@kenelafia/config/env/load'
import { createPool, runMigrations } from './db.js'
import { errorCode, errorName, log } from '../runtime/observability.js'

async function main(): Promise<void> {
  const pool = createPool()
  try {
    await runMigrations(pool)
    log('info', 'migrations_applied')
  } finally {
    await pool.end()
  }
}

main().catch((err) => {
  // Name only: a migration failure can quote a row value in its message.
  log('error', 'migrations_failed', { error: errorName(err), code: errorCode(err) })
  process.exit(1)
})
