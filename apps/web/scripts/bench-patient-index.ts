/**
 * Benchmark: patient-index unlock cost vs. patient count.
 *
 * WHY. The in-memory patient index is rebuilt at every unlock by loading every ACTIVE
 * patient row and decrypting it under the session DEK (`loadActivePatients`). This harness turns the
 * assumed "hundreds to a few thousand records/site" into numbers: it seeds N synthetic patients
 * through the REAL sealing path (AES-GCM per record, like production) and times the unlock rebuild,
 * so the supported patient count per client profile can be stated from data instead of guessed.
 *
 * FIDELITY (read before trusting a number). This runs in Node over `fake-indexeddb`, not a browser:
 *   - The AES-GCM DECRYPT cost is REAL (Node WebCrypto, the same primitive the browser uses) and is
 *     the dominant, CPU-bound part of the unlock — this is the number that scales and that a low-end
 *     device pays. Report it as µs/record.
 *   - The IndexedDB read is `fake-indexeddb` (in-memory JS), FASTER than a real browser's IDB on a
 *     low-end tablet. So the TOTAL wall time here is a LOWER BOUND on a device; the decrypt share is
 *     the transferable signal. A real-device figure needs the same seeding run in the app, with
 *     `performance` marks read around the unlock.
 *
 * USAGE. `pnpm --filter @kenelafia/web bench:patient-index [counts]`
 *   e.g. `pnpm --filter @kenelafia/web bench:patient-index 500,2000,10000`
 * The default counts match the issue's fixtures. Nothing here writes to a server or to disk.
 */
import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { openDb } from '@/repo/db/schema'
import { makeRepositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { loadActivePatients } from '@/repo/patientIndex'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import type { WriteContext, Draft } from '@/repo/repository'
import type { Patient } from '@kenelafia/domain/entities'

const ctx: WriteContext = {
  siteId: 'site-bench',
  deviceId: 'device-bench',
  userId: 'user-bench',
  role: 'ItAdmin',
}

// A small pool of synthetic names (NEVER real patient data — the health-data rules). Varied so the index
// builds realistic normalized/phonetic fields rather than N copies of one row.
const FAMILIES = ['Traoré', 'Koné', 'Diallo', 'Diarra', 'Coulibaly', 'Keïta', 'Cissé', 'Touré']
const GIVENS = ['Awa', 'Aminata', 'Fatoumata', 'Ibrahim', 'Moussa', 'Oumar', 'Salif', 'Kadidia']

function draft(i: number): Draft<Patient, never> {
  return {
    family: FAMILIES[i % FAMILIES.length],
    given: [GIVENS[i % GIVENS.length], `N${i}`],
    gender: i % 2 === 0 ? 'female' : 'male',
    birthDate: `19${50 + (i % 50)}-0${1 + (i % 9)}-1${i % 9}`,
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    phone: `7${String(6000000 + i).slice(0, 7)}`,
  } as Draft<Patient, never>
}

async function benchOne(count: number): Promise<{ count: number; loadMs: number; perRecordUs: number }> {
  const dbName = `bench-patientindex-${count}-${Date.now()}`
  const db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek())) // REAL DEK: seeding and load go through AES-GCM, like prod.
  const repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM Bench',
    codePrefix: 'CSB',
    createdAt: '2026-01-01T00:00:00.000Z',
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)

  for (let i = 0; i < count; i++) await repos.patients.create(draft(i), ctx)

  // The measured operation: the unlock rebuild (read every active row + decrypt under the DEK).
  const start = performance.now()
  const { patients, unreadableIds } = await loadActivePatients(db, kp)
  const loadMs = performance.now() - start
  if (patients.length !== count || unreadableIds.length !== 0) {
    throw new Error(
      `bench integrity: expected ${count} readable, got ${patients.length} (+${unreadableIds.length} unreadable)`,
    )
  }

  db.close()
  await Dexie.delete(dbName)
  return { count, loadMs, perRecordUs: (loadMs * 1000) / count }
}

async function main(): Promise<void> {
  const arg = process.argv[2]
  const counts = (arg ? arg.split(',') : ['500', '2000', '10000'])
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n) && n > 0)
  if (counts.length === 0) throw new Error('no valid counts (usage: bench-patient-index 500,2000,10000)')

  console.log('patient-index unlock benchmark (issue #297) — fake-indexeddb, real AES-GCM DEK')
  console.log(
    '  loadMs = wall time of loadActivePatients (LOWER BOUND vs a real device — see file header)',
  )
  console.log(
    '  us/rec = decrypt-dominated per-record cost (the transferable, device-relevant signal)\n',
  )
  console.log('   count |    loadMs |   us/rec')
  console.log('  -------+-----------+---------')
  for (const count of counts) {
    const r = await benchOne(count)
    console.log(
      `  ${String(r.count).padStart(6)} | ${r.loadMs.toFixed(1).padStart(9)} | ${r.perRecordUs.toFixed(1).padStart(7)}`,
    )
  }
}

main().catch((err: unknown) => {
  console.error(err)
  process.exit(1)
})
