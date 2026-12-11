/**
 * `pnpm --filter @kenelafia/sync-api site:export -- --site <id> --out <dir>` — whole-facility export
 * package. Exit 0 only when the package is complete (`manifest.json` → `complete: true`).
 */
import '@kenelafia/config/env/load'
import { createPool } from '../db/db.js'
import { exportSitePackage } from './siteExport.js'

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 ? process.argv[at + 1] : undefined
}

async function main(): Promise<void> {
  const site = arg('site')
  const out = arg('out')
  if (!site || !out) {
    process.stderr.write('usage: site:export --site <siteId> --out <emptyDirectory>\n')
    process.exit(2)
  }
  const pool = createPool()
  try {
    const manifest = await exportSitePackage(pool, site, out)
    process.stdout.write(
      `exported ${manifest.counts.entities} entities, ${manifest.counts.identities} identities, ` +
        `${manifest.counts.attachmentRows} attachment rows, ${manifest.counts.attachmentObjects} objects ` +
        `(${manifest.counts.attachmentBytes} bytes copied, ${manifest.unreadable.objects} not copied ` +
        `or not matching their digest) (complete: ${manifest.complete})\n`,
    )
    process.exitCode = manifest.complete ? 0 : 1
  } finally {
    await pool.end()
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})
