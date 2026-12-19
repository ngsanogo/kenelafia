#!/usr/bin/env node
/**
 * Download OHDSI Eunomia GiBleed into var/eunomia/ (gitignored).
 * Usage: pnpm eunomia:fetch
 * Optional: EUNOMIA_DATA_FOLDER=/path pnpm eunomia:fetch
 *          pnpm eunomia:fetch --extract
 */
import { eunomiaDir, extractEunomiaGiBleed, fetchEunomiaGiBleed } from './fetch.js'

const extract = process.argv.includes('--extract')
const dir = eunomiaDir()
process.stdout.write(`Fetching Eunomia GiBleed into ${dir} …\n`)
const result = await fetchEunomiaGiBleed(dir)
process.stdout.write(`Zip: ${result.zipPath} (${result.bytes} bytes)\n`)
if (extract) {
  const out = await extractEunomiaGiBleed(dir)
  process.stdout.write(`Extracted: ${out}\n`)
}
process.stdout.write(
  'Done. Headers are checked in @kenelafia/omop-cdm tests; do not commit var/eunomia/.\n',
)
