/**
 * Download OHDSI EunomiaDatasets GiBleed into `var/eunomia/` (gitignored).
 *
 * Same pattern as `vocabulary:fetch`: the corpus stays off the public tree. GiBleed is Synthea-
 * derived synthetic data hosted under Apache-2.0; rows still embed Athena concept ids — do not
 * commit the unzipped CSVs. Use for local CDM shape checks beside `pnpm vocabulary:fetch`.
 *
 * Product note: OMOP is an export boundary; the analytics warehouse left the product (ADR 0019). This
 * fetch does not load a warehouse and does not seed the demo chart.
 */
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Commit that last touched GiBleed_5.3.zip (2023-09-18). `main` is not pinned. */
const EUNOMIA_GIBLEED_COMMIT = 'a11ad148a6b1b1fafb75a1e40c504c887db76fa4'
const EUNOMIA_GIBLEED_5_3_URL = `https://raw.githubusercontent.com/OHDSI/EunomiaDatasets/${EUNOMIA_GIBLEED_COMMIT}/datasets/GiBleed/GiBleed_5.3.zip`

const EUNOMIA_GIBLEED_ZIP_NAME = 'GiBleed_5.3.zip'
/** GiBleed 5.3 is a few megabytes; refuse a body that cannot be that zip. */
const EUNOMIA_MAX_BYTES = 50 * 1024 * 1024
const EUNOMIA_FETCH_MS = 120_000

export function eunomiaDir(override?: string): string {
  if (override?.trim()) return override.trim()
  if (process.env.EUNOMIA_DATA_FOLDER?.trim()) return process.env.EUNOMIA_DATA_FOLDER.trim()
  // apps/sync-api/src/eunomia → repo root
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
  return join(root, 'var', 'eunomia')
}

export interface FetchEunomiaResult {
  dir: string
  zipPath: string
  bytes: number
}

/** Download GiBleed_5.3.zip when missing or when `force` is set. */
export async function fetchEunomiaGiBleed(
  dir = eunomiaDir(),
  opts: { force?: boolean; url?: string } = {},
): Promise<FetchEunomiaResult> {
  await mkdir(dir, { recursive: true })
  const zipPath = join(dir, EUNOMIA_GIBLEED_ZIP_NAME)
  if (!opts.force) {
    try {
      const st = await stat(zipPath)
      if (st.isFile() && st.size > 0) return { dir, zipPath, bytes: st.size }
    } catch {
      /* download */
    }
  }
  const url = opts.url ?? EUNOMIA_GIBLEED_5_3_URL
  const tmp = `${zipPath}.partial`
  await rm(tmp, { force: true })
  const res = await fetch(url, { signal: AbortSignal.timeout(EUNOMIA_FETCH_MS), redirect: 'follow' })
  if (!res.ok || !res.body) {
    throw new Error(`Eunomia download failed: HTTP ${res.status} for ${url}`)
  }
  const declared = Number(res.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > EUNOMIA_MAX_BYTES) {
    throw new Error(`Eunomia download refused: ${declared} bytes exceeds ${EUNOMIA_MAX_BYTES}`)
  }
  await pipeline(res.body as unknown as NodeJS.ReadableStream, createWriteStream(tmp))
  const written = await stat(tmp)
  if (written.size === 0 || written.size > EUNOMIA_MAX_BYTES) {
    await rm(tmp, { force: true })
    throw new Error(`Eunomia download refused: unexpected size ${written.size}`)
  }
  await rename(tmp, zipPath)
  return { dir, zipPath, bytes: written.size }
}

/** Unzip into `dir/GiBleed_5.3/` using system `unzip`. Idempotent with `-o`. */
export async function extractEunomiaGiBleed(dir = eunomiaDir()): Promise<string> {
  const zipPath = join(dir, EUNOMIA_GIBLEED_ZIP_NAME)
  await mkdir(dir, { recursive: true })
  await execFileAsync('unzip', ['-o', '-q', zipPath, '-d', dir])
  return join(dir, 'GiBleed_5.3')
}
