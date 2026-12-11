#!/usr/bin/env node
/**
 * Refresh one facility's warehouse landing rows (`ops_extract.entities`).
 *
 *   From a checkout:   SITE_ID=<site> pnpm --filter @kenelafia/sync-api analytics:extract
 *   In the image:      SITE_ID=<site> node dist/analytics/loadOpsExtractCli.js --allow-production
 *
 * Reads DATABASE_URL, the at-rest payload keyring (SYNC_PAYLOAD_SECRET…), the identity-vault keyring
 * (SYNC_IDENTITY_SECRET…, a Patient's sex and birth date live there) and
 * OMOP_PSEUDONYM_SECRET, the key of every pseudonym and date shift the landing rows carry
 * (`omop/pseudonym.ts`). Refuses when any is missing — never a default key.
 *
 * Under NODE_ENV=production the extract refuses unless `--allow-production` is given: copying a
 * facility's records into the analytic path is processing the DPIA must cover, and the working rules
 * require a security and legal review before real patient data enters it. The flag records that
 * the operator holds that review; it is not a formality to add to a script.
 */
import '@kenelafia/config/env/load'
import { createPool } from '../db/db.js'
import { isProductionRuntime } from '../config.js'
import { requireOmopPseudonymSecret, sitePseudonymiser } from '../omop/pseudonym.js'
import { extractSiteToOpsExtract } from './opsExtract.js'

const ALLOW_PRODUCTION = '--allow-production'

async function main(): Promise<number> {
  const siteId = process.env.SITE_ID?.trim()
  if (!siteId) {
    process.stderr.write('SITE_ID is required: the extract copies one facility at a time.\n')
    return 1
  }
  if (isProductionRuntime() && !process.argv.includes(ALLOW_PRODUCTION)) {
    process.stderr.write(
      'NODE_ENV=production: refusing to copy a facility into the analytic path without ' +
        `${ALLOW_PRODUCTION}.\nPass it only once the security and legal review of that path ` +
        '(docs/compliance/dpia.md) is recorded for this deployment.\n',
    )
    return 1
  }
  const pseudonymiser = sitePseudonymiser(requireOmopPseudonymSecret(), siteId)
  const pool = createPool()
  try {
    const result = await extractSiteToOpsExtract(pool, siteId, pseudonymiser)
    // Counts only — never an id or a value.
    process.stdout.write(`${JSON.stringify({ ops_extract: result })}\n`)
    return 0
  } finally {
    await pool.end()
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  },
)
