/**
 * Local IndexedDB → sync API → PostgreSQL. Prerequisite: `pnpm dev:api` + `.env`. Usage: `pnpm sync:simulate`.
 */
import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { openDb } from '../src/repo/db/schema.js'
import { makeRepositories } from '../src/repo/repositories.js'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { openRecord, type SealedBlob } from '@/core/keyvault'
import { pushAll } from '../src/sync/push.js'
import {
  allowDevTlsIfNeeded,
  cliEnroll,
  cliKeyProvider,
  ensureBootstrapAuthor,
  syncApiOrigin,
  syncApiUrl,
  syncFetch,
} from './syncApiCli.js'

allowDevTlsIfNeeded()

const preferredSiteId = `sim-${Date.now()}`
const deviceId = crypto.randomUUID()

async function waitForHealth(maxAttempts = 30): Promise<void> {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const res = await syncFetch(syncApiUrl('/api/v1/health'))
      if (res.ok) {
        const body = (await res.json()) as { db: string }
        if (body.db === 'up') return
      }
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error(
    `API unavailable at ${syncApiOrigin} — run pnpm demo or pnpm dev:api (SYNC_API_URL in .env).`,
  )
}

async function main(): Promise<void> {
  console.log('⏳ Waiting for API + PostgreSQL…')
  await waitForHealth()
  console.log('✓ API available')

  console.log('📝 Enrolling site + workstation…')
  const enrolled = await cliEnroll({
    siteId: preferredSiteId,
    siteName: 'CSCOM Simulation',
    codePrefix: 'SIM',
    deviceId,
    deviceLabel: 'Simulateur CLI',
  })
  const siteId = enrolled.siteId
  console.log(`✓ Token issued for site ${siteId} (mode ${enrolled.mode})`)

  const dbName = `kenelafia-sim-${Date.now()}`
  const db = openDb(dbName)
  // Sealed like production — see cliKeyProvider for why an unsealed bench is a false green.
  const keyProvider = await cliKeyProvider()
  const repos = makeRepositories(db, keyProvider)

  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId,
    name: 'CSCOM Simulation',
    codePrefix: 'SIM',
    createdAt: nowIso(),
    enrolledBy: crypto.randomUUID(),
  }
  await db.singletons.put({
    key: SINGLETON.device,
    deviceId,
    createdAt: nowIso(),
    label: 'Simulateur CLI',
  })
  await db.singletons.put(site)

  const ctx = { siteId, deviceId, userId: crypto.randomUUID(), role: 'ItAdmin' as const }
  await ensureBootstrapAuthor(repos, ctx, {
    name: 'Dr Simulation',
    username: `sim-${siteId.replace(/-/g, '').slice(-8)}`,
  })
  console.log('👤 Creating local patient (IndexedDB)…')
  const patient = await repos.patients.create(
    {
      family: 'Diallo',
      given: ['Aminata'],
      gender: 'female',
      birthDate: '1992-06-12',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  console.log(`✓ Patient ${patient.readableId} created (${patient.id})`)

  console.log('☁️  Pushing to PostgreSQL…')
  const report = await pushAll(db, siteId, deviceId, {
    baseUrl: syncApiOrigin,
    token: enrolled.token,
    // Mutating sync refuses to leave without the person session.
    personSession: enrolled.personSession,
    // Required once sealed: outbox patch is sealed; toWireChange must open it.
    keyProvider,
  })
  console.log(`✓ Push: ${report.acked} ack(s), ${report.errors} error(s), ${report.review} review`)

  const statusRes = await syncFetch(syncApiUrl('/api/v1/sync/entities/Patient'), {
    headers: {
      Authorization: `Bearer ${enrolled.token}`,
      'X-Person-Session': enrolled.personSession,
    },
  })
  if (!statusRes.ok) {
    throw new Error(`GET /entities/Patient responded ${statusRes.status}: ${await statusRes.text()}`)
  }
  // Pull wire: clear keys + sealed enc only — match by id and open the envelope, not clear family.
  const entities = (await statusRes.json()) as {
    entities: { id: string; family?: unknown; enc?: SealedBlob }[]
  }
  const found = entities.entities.find((e) => e.id === patient.id)
  if (!found) throw new Error('Patient missing from the server after sync')
  if (found.family !== undefined) {
    throw new Error('The server served the patient name in clear on the pull wire')
  }
  const dek = keyProvider.getDek()
  if (!found.enc || !dek) throw new Error('Pulled patient carries no sealed envelope to open')
  const opened = await openRecord<{ family: string; given: string[] }>(
    dek,
    'Patient',
    found.id,
    found.enc,
  )
  if (opened.family !== 'Diallo') throw new Error('Pulled envelope does not hold the pushed patient')

  console.log('✅ Simulation succeeded — patient stored in PostgreSQL and readable after pull:')
  console.log(`   ${opened.family} ${opened.given.join(' ')}`)

  db.close()
  await Dexie.delete(dbName)
}

main().catch((err) => {
  console.error('❌', err instanceof Error ? err.message : err)
  process.exit(1)
})
