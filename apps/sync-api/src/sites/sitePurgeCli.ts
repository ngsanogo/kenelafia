/**
 * `pnpm --filter @kenelafia/sync-api site:purge -- --site <id> --confirm <id> --legal-basis "<source>"`
 * — purge one OFFBOARDED facility now and print the proof.
 *
 * Refuses an active facility, a missing confirmation and a placeholder legal basis. Exit 0 only when
 * the proof is clean: no entity, identity row, attachment row or stored object is left.
 */
import '@kenelafia/config/env/load'
import { createPool } from '../db/db.js'
import { purgeSiteOnDemand } from './siteOffboardingPurge.js'

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 ? process.argv[at + 1] : undefined
}

async function main(): Promise<void> {
  const site = arg('site')
  if (!site) {
    process.stderr.write('usage: site:purge --site <id> --confirm <id> --legal-basis "<source>"\n')
    process.exit(2)
  }
  const pool = createPool()
  try {
    const outcome = await purgeSiteOnDemand(pool, site, {
      confirmSiteId: arg('confirm') ?? '',
      legalBasis: arg('legal-basis') ?? '',
    })
    if (!outcome.ok) {
      process.stderr.write(`refused: ${outcome.refusal}\n`)
      process.exit(1)
    }
    process.stdout.write(
      `${JSON.stringify({ purged: outcome.result, proof: outcome.proof }, null, 2)}\n`,
    )
    process.exitCode = outcome.proof.clean ? 0 : 1
  } finally {
    await pool.end()
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})
