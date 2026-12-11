/**
 * Full demo dataset: IndexedDB → sync API → PostgreSQL, then pull into a second DB and compare.
 * Prerequisite: `pnpm dev:api` (or `pnpm demo`) + root `.env`. Usage: `pnpm sync:demo`.
 */
import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { openDb, ENTITY_TABLE } from '../src/repo/db/schema.js'
import { makeRepositories } from '../src/repo/repositories.js'
import { PatientIndex } from '../src/repo/patientIndex.js'
import { seedDemoData } from '../src/demo/demoSeed.js'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { pushAll } from '../src/sync/push.js'
import { pullAll } from '../src/sync/pull.js'
import { SYNCABLE_ENTITY_KINDS, type EntityKind } from '@kenelafia/api-contract'
import {
  allowDevTlsIfNeeded,
  assertLocalStoreSealed,
  cliEnroll,
  cliKeyProvider,
  ensureBootstrapAuthor,
  syncApiOrigin,
  syncApiUrl,
  syncFetch,
} from './syncApiCli.js'

allowDevTlsIfNeeded()

async function waitForHealth(maxAttempts = 30): Promise<void> {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const res = await syncFetch(syncApiUrl('/api/v1/health'))
      if (res.ok && ((await res.json()) as { db: string }).db === 'up') return
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error(
    `API unavailable at ${syncApiOrigin} \u2014 run pnpm demo or pnpm dev:api (SYNC_API_URL in .env).`,
  )
}

/**
 * Count live entities following the cursor. An unpaginated GET caps at defaultPullLimit, so large
 * kinds would report a permanent phantom gap.
 */
async function countOnServer(kind: EntityKind, token: string, personSession: string): Promise<number> {
  const PAGE = 1000 // SYNC_LIMITS.maxPullLimit
  let cursor: string | undefined
  let total = 0
  for (;;) {
    const qs = new URLSearchParams({ limit: String(PAGE) })
    if (cursor) qs.set('sinceHlc', cursor)
    const res = await syncFetch(syncApiUrl(`/api/v1/sync/entities/${kind}?${qs.toString()}`), {
      headers: { Authorization: `Bearer ${token}`, 'X-Person-Session': personSession },
    })
    if (!res.ok) throw new Error(`GET /entities/${kind} responded ${res.status}`)
    const body = (await res.json()) as {
      entities: { deletedAt?: string | null; updatedAtHlc?: string }[]
      nextSinceHlc?: string
    }
    total += body.entities.filter((e) => e.deletedAt == null).length
    if (body.entities.length < PAGE) return total
    const next = body.nextSinceHlc ?? body.entities[body.entities.length - 1]?.updatedAtHlc
    // No cursor to advance on a full page means we would loop forever re-reading it.
    if (!next || next === cursor) throw new Error(`Pagination stuck on ${kind} (cursor ${next})`)
    cursor = next
  }
}

async function main(): Promise<void> {
  console.log('\u23f3 Waiting for API + PostgreSQL\u2026')
  await waitForHealth()

  const preferredSiteId = `demo-${Date.now()}`
  const deviceId = crypto.randomUUID()
  const userId = crypto.randomUUID()

  console.log('\ud83d\udcdd Enrolling site + workstation\u2026')
  const enrolled = await cliEnroll({
    siteId: preferredSiteId,
    siteName: 'CSCOM D\u00e9mo',
    codePrefix: 'DEM',
    deviceId,
    deviceLabel: 'D\u00e9mo CLI',
    // Full demo spans imaging/pharmacy; without entitlements those rows park as module_disabled.
    moduleFlags: { imaging: true, pharmacy: true },
  })
  const { token, siteId, personSession } = enrolled
  console.log(`\u2713 Token issued for site ${siteId} (mode ${enrolled.mode})`)

  const dbName = `kenelafia-demo-sync-${Date.now()}`
  const db = openDb(dbName)
  // Sealed like production — without a key provider repos write cleartext (see cliKeyProvider).
  const keyProvider = await cliKeyProvider()
  const repos = makeRepositories(db, keyProvider)
  const index = new PatientIndex()
  index.replaceAll([])
  await db.singletons.put({
    key: SINGLETON.device,
    deviceId,
    createdAt: nowIso(),
    label: 'D\u00e9mo CLI',
  })
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId,
    name: 'CSCOM D\u00e9mo',
    codePrefix: 'DEM',
    createdAt: nowIso(),
    enrolledBy: userId,
  }
  await db.singletons.put(site)

  const ctx = { siteId, deviceId, userId, role: 'ItAdmin' as const }
  await ensureBootstrapAuthor(repos, ctx, {
    name: 'Administrateur D\u00e9mo CLI',
    username: `demo-${siteId.replace(/-/g, '').slice(-8)}`,
  })

  const bulk = Math.max(0, Math.trunc(Number(process.env.DEMO_BULK ?? 0)))
  console.log(
    `\ud83c\udf31 Seeding the FULL demo data set (local IndexedDB)${bulk ? ` + ${bulk} bulk records` : ''}\u2026`,
  )
  const seeded = await seedDemoData(db, repos, index, ctx, { bulkPatients: bulk })
  console.log(
    `\u2713 ${seeded.added} records + ${seeded.details.encounters} encounters, ${seeded.details.observations} vitals, ` +
      `${seeded.details.appointments} appointments, ${seeded.details.invoices} invoices (merged: ${seeded.details.merged})`,
  )

  const sealedRows = await assertLocalStoreSealed(db)
  console.log(`\u2713 Encryption at rest verified: ${sealedRows} sealed rows, 0 in clear text.`)

  console.log('\u2601\ufe0f  Pushing to PostgreSQL\u2026')
  // keyProvider required once sealed: outbox patch is sealed; toWireChange must open it.
  const report = await pushAll(db, siteId, deviceId, {
    baseUrl: syncApiOrigin,
    token,
    // Mutating sync refuses to leave without the person session.
    personSession,
    maxBatches: 5000,
    keyProvider,
  })
  console.log(
    `\u2713 Push: ${report.acked} acked, ${report.errors} error, ${report.review} review, ${report.skipped} skipped`,
  )

  console.log('\n\ud83d\udcca LOCAL A (IndexedDB) \u2194 SERVER (PostgreSQL) comparison by kind:')
  console.log('   entity kind          | local | server  | synced?')
  console.log('   ---------------------|-------|---------|--------------')
  let mismatches = 0
  for (const kind of Object.keys(ENTITY_TABLE) as EntityKind[]) {
    const local = await db.table(ENTITY_TABLE[kind]).where('del').equals(0).count()
    if (local === 0) continue
    const syncable = (SYNCABLE_ENTITY_KINDS as readonly string[]).includes(kind)
    const server = syncable ? await countOnServer(kind, token, personSession) : 0
    let ok: string
    if (kind === 'Attachment' && syncable) {
      /**
       * Metadata must not arrive before bytes. Rows are withheld until uploadStatus === 'synced';
       * this bench never uploads blobs, so server count equals already-synced rows (usually zero).
       */
      const rows = await db.attachments.where('del').equals(0).toArray()
      const pushable = rows.filter((r) => r.uploadStatus === 'synced').length
      if (server === pushable) {
        ok =
          pushable === 0
            ? `\u2014 (${rows.length} awaiting bytes \u2014 metadata withheld, intended)`
            : '\u2705 yes'
      } else {
        ok = `\u274c GAP (${pushable} ready, ${server} on the server)`
        mismatches++
      }
    } else {
      ok = syncable ? (server === local ? '\u2705 yes' : `\u274c GAP`) : '\u2014 (not syncable)'
      if (syncable && server !== local) mismatches++
    }
    console.log(
      `   ${kind.padEnd(20)} | ${String(local).padStart(5)} | ${String(server).padStart(7)} | ${ok}`,
    )
  }

  console.log('\n\ud83d\udd04 PULL round-trip: second device pulls from server\u2026')
  const deviceBId = crypto.randomUUID()
  const dbBName = `kenelafia-demo-sync-B-${Date.now()}`
  const dbB = openDb(dbBName)
  await dbB.singletons.put({
    key: SINGLETON.device,
    deviceId: deviceBId,
    createdAt: nowIso(),
    label: 'D\u00e9mo CLI \u2014 device B',
  })
  await dbB.singletons.put({ ...site, createdAt: nowIso() })

  const pullReport = await pullAll(dbB, { baseUrl: syncApiOrigin, token, personSession })
  console.log(
    `\u2713 Pull: ${pullReport.applied} applied, ${pullReport.skipped} skipped (LWW), ${pullReport.held} held (loss prevention)`,
  )

  // Wire carries sealed enc; device B re-stores ciphertext openable with the site DEK.
  const sealedOnB = await assertLocalStoreSealed(dbB)
  console.log(
    `\u2713 Encryption preserved through the round-trip: ${sealedOnB} sealed rows on device B.`,
  )

  console.log('\n\ud83d\udcca DEVICE A \u2194 DEVICE B comparison (via pull) by kind:')
  console.log('   entity kind          | device A | device B | round-trip?')
  console.log('   ---------------------|----------|----------|--------------')
  let pullMismatches = 0
  for (const kind of Object.keys(ENTITY_TABLE) as EntityKind[]) {
    const countA = await db.table(ENTITY_TABLE[kind]).where('del').equals(0).count()
    if (countA === 0) continue
    const countB = await dbB.table(ENTITY_TABLE[kind]).where('del').equals(0).count()
    const syncable = (SYNCABLE_ENTITY_KINDS as readonly string[]).includes(kind)
    let ok: string
    if (!syncable) {
      ok = '\u2014 (not syncable)'
    } else if (kind === 'Attachment') {
      ok = '\u2014 (binary handled separately)'
    } else {
      ok = countA === countB ? '\u2705 yes' : `\u274c GAP (${countA - countB})`
      if (countA !== countB) pullMismatches++
    }
    console.log(
      `   ${kind.padEnd(20)} | ${String(countA).padStart(8)} | ${String(countB).padStart(8)} | ${ok}`,
    )
  }

  db.close()
  dbB.close()
  await Dexie.delete(dbName)
  await Dexie.delete(dbBName)

  if (report.errors > 0) {
    throw new Error(`Incomplete push: ${report.errors} error(s).`)
  }
  if (mismatches > 0 && report.review === 0) {
    throw new Error(`Incomplete push: ${mismatches} local\u2194server count gap(s).`)
  }
  if (mismatches > 0 && report.review > 0) {
    console.log(
      `\n\u26a0\ufe0f  ${mismatches} count gap(s) tied to ${report.review} change(s) in the review queue (intended behaviour).`,
    )
  } else {
    console.log('\n\u2705 PUSH: every syncable clinical entity reached PostgreSQL.')
  }
  if (pullMismatches > 0) {
    throw new Error(`Incomplete pull: ${pullMismatches} device A\u2194B count gap(s).`)
  }
  console.log('\u2705 PULL: complete round-trip \u2014 device B received the same entities as device A.')
  if (report.review > 0) {
    console.log(
      `\u26a0\ufe0f  ${report.review} IN-PLACE UPDATES (encounter closure, appointment status, end of pregnancy) were\n` +
        "   routed to the server's REVIEW QUEUE (append-only clinical anti-overwrite) \u2014 INTENDED\n" +
        '   behaviour: their new fields (e.g. a "finished" status) are therefore not yet applied server-side.',
    )
  }
  // Derive from SYNCABLE_ENTITY_KINDS — do not hand-keep a local-only list.
  const localOnly = (Object.keys(ENTITY_TABLE) as EntityKind[]).filter(
    (kind) => !(SYNCABLE_ENTITY_KINDS as readonly string[]).includes(kind),
  )
  console.log(`ℹ️  Local-only kinds (never replicated): ${localOnly.join(', ') || 'none'}.`)
}

main().catch((err) => {
  console.error('\u274c', err instanceof Error ? err.message : err)
  process.exit(1)
})
