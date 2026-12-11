#!/usr/bin/env node
/**
 * Gzip budgets for the web app (raise BUDGET_KB in the same commit as the growth).
 * Clinical chunks under assets/clinical/ are excluded from SW precache and from `total`.
 * Patient booking assets (`patient-*`) have a separate budget.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ASSETS = join(ROOT, 'apps/web/dist/assets')

/** `total` = precached weight (clinical/ excluded from the service worker). */
// patient total includes lazy chunks such as Leaflet.
const BUDGET_KB = { entry: 260, total: 540, patient: 180 }

const kb = (bytes) => Math.round((bytes / 1024) * 10) / 10

/**
 * Vite hash suffix is exactly eight base64url chars; a looser pattern false-flags chunk names.
 * Two non-facade siblings for one logical key means a poisoned dist tree — refuse before measuring.
 */
function logicalAssetKey(relPath) {
  const base = relPath.split('/').pop() ?? relPath
  return base.replace(/-[A-Za-z0-9_-]{8}(\.[a-z0-9]+)$/i, '$1')
}

/** Rollup re-export facades share a logical key with the real chunk but must not count as stale dist. */
function isReExportFacade(code) {
  const withoutReexports = code
    .replace(/import\s*["'][^"']+["']\s*;?/g, '')
    .replace(/import\s*\{[^}]*\}\s*from\s*["'][^"']+["']\s*;?/g, '')
    .replace(/export\s*\*\s*from\s*["'][^"']+["']\s*;?/g, '')
    .replace(/export\s*\{[^}]*\}\s*from\s*["'][^"']+["']\s*;?/g, '')
    .replace(/[\s;]/g, '')
  return withoutReexports.length === 0
}

function collectUnder(dir, prefix = '') {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return null
  }
  const out = []
  for (const ent of entries) {
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name
    const path = join(dir, ent.name)
    if (ent.isDirectory()) {
      out.push(...collectUnder(path, rel))
      continue
    }
    if (!ent.name.endsWith('.js') && !ent.name.endsWith('.css')) continue
    const raw = readFileSync(path)
    out.push({
      name: rel,
      bytes: statSync(path).size,
      gzip: gzipSync(raw).length,
      clinical: rel.startsWith('clinical/') || rel.includes('/clinical/'),
      patient: rel.startsWith('patient-'),
      facade: ent.name.endsWith('.js') && isReExportFacade(raw.toString('utf8')),
    })
  }
  return out
}

function collect() {
  const assets = collectUnder(ASSETS)
  if (assets === null) {
    console.error(
      `\ncheck-bundle-size: no build found in ${ASSETS}.\n` +
        `  Run \`pnpm --filter @kenelafia/web build\` first.\n` +
        `  This guard FAILS rather than passing without measuring anything: a budget that cannot be\n` +
        `  verified must never read as a budget that was respected.\n`,
    )
    process.exit(1)
  }

  if (assets.length === 0) {
    console.error(`\ncheck-bundle-size: ${ASSETS} contains no .js or .css. Incomplete build?\n`)
    process.exit(1)
  }

  const byLogical = new Map()
  for (const a of assets) {
    const key = logicalAssetKey(a.name)
    const list = byLogical.get(key) ?? []
    list.push(a)
    byLogical.set(key, list)
  }
  // Stale dist: multiple non-facade hashed siblings for one logical key (false budget inflation).
  const stale = [...byLogical.entries()]
    .map(([key, list]) => [key, list.filter((a) => !a.facade).map((a) => a.name)])
    .filter(([, names]) => names.length > 1)
  if (stale.length > 0) {
    console.error(
      `\ncheck-bundle-size: stale dist/ — multiple hashed siblings for the same asset.\n` +
        `  Measuring this tree would DOUBLE (or more) the precache budget: a false red.\n` +
        `  Wipe apps/web/dist and rebuild (\`pnpm --filter @kenelafia/web build\`; the build\n` +
        `  script now empties dist/ first).\n\n` +
        stale
          .slice(0, 8)
          .map(([key, names]) => `  ${key}:\n` + names.map((n) => `    - ${n}`).join('\n'))
          .join('\n') +
        `\n`,
    )
    process.exit(1)
  }

  return assets
}

const assets = collect()

/** Entry budget: index + main JS/CSS (named patterns, not manifest — keeps the guard readable). */
const baseName = (a) => a.name.split('/').pop() ?? a.name
const largest = (prefix) =>
  assets
    .filter((a) => baseName(a).startsWith(prefix) && a.name.endsWith('.js'))
    .sort((a, b) => b.gzip - a.gzip)[0]
const bootJs = largest('index-')
const appJs = largest('main-')
const entryCss = assets.filter((a) => {
  const base = baseName(a)
  return (base.startsWith('index-') || base.startsWith('main-')) && base.endsWith('.css')
})

if (!bootJs || !appJs) {
  console.error(
    `\ncheck-bundle-size: no \`index-*.js\` boot entry or no \`main-*.js\` app chunk — has the naming convention changed?\n`,
  )
  process.exit(1)
}

const entryGzip = bootJs.gzip + appJs.gzip + entryCss.reduce((s, a) => s + a.gzip, 0)
const precached = assets.filter((a) => !a.clinical && !a.patient)
const patient = assets.filter((a) => a.patient)
const patientGzip = patient.reduce((s, a) => s + a.gzip, 0)
const clinical = assets.filter((a) => a.clinical)
const totalGzip = precached.reduce((s, a) => s + a.gzip, 0)
const clinicalGzip = clinical.reduce((s, a) => s + a.gzip, 0)
const diskGzip = assets.reduce((s, a) => s + a.gzip, 0)

const failures = []
if (kb(entryGzip) > BUDGET_KB.entry) {
  failures.push(`  entry : ${kb(entryGzip)} kB gzip > budget ${BUDGET_KB.entry} kB`)
}
if (kb(totalGzip) > BUDGET_KB.total) {
  failures.push(`  precached total : ${kb(totalGzip)} kB gzip > budget ${BUDGET_KB.total} kB`)
}
// Missing patient-* means the patient build did not run, not zero weight.
if (patient.length === 0) {
  failures.push(`  patient page : no \`patient-*\` asset — the patient build did not run`)
} else if (kb(patientGzip) > BUDGET_KB.patient) {
  failures.push(`  patient page : ${kb(patientGzip)} kB gzip > budget ${BUDGET_KB.patient} kB`)
}

if (failures.length > 0) {
  const heaviest = [...precached].sort((a, b) => b.gzip - a.gzip).slice(0, 5)
  console.error(
    `\ncheck-bundle-size: weight budget exceeded.\n\n${failures.join('\n')}\n\n` +
      `The 5 heaviest precached files:\n` +
      heaviest.map((a) => `  ${kb(a.gzip).toString().padStart(7)} kB  ${a.name}`).join('\n') +
      `\n\nThis is not a prohibition, it is a trade-off to be made VISIBLE. If the cost is justified,\n` +
      `raise BUDGET_KB in scripts/check-bundle-size.mjs IN THE SAME COMMIT, saying why.\n` +
      `What is prevented here is the drift nobody notices — not deliberate growth.\n` +
      `Reminder §6: the target is a low-end Android on a weak connection.\n`,
  )
  process.exit(1)
}

console.log(
  `check-bundle-size: entry ${kb(entryGzip)} kB / ${BUDGET_KB.entry} kB · ` +
    `precached ${kb(totalGzip)} kB / ${BUDGET_KB.total} kB · ` +
    `clinical-on-demand ${kb(clinicalGzip)} kB · patient page ${kb(patientGzip)} kB / ${BUDGET_KB.patient} kB · ` +
    `disk ${kb(diskGzip)} kB ` +
    `(gzip, ${precached.length} precached + ${clinical.length} clinical).`,
)
