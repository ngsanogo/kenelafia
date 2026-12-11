import { describe, it, expect, beforeEach } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, loadSite } from '@/app/runtime'
import type { ReadScope } from '@/auth/readGuard'
import { authenticate } from '@/auth/session'
import { loadActivePatients } from '@/repo/patientIndex'
import {
  DEMO_BACKGROUND_PATIENTS,
  DEMO_SEED_VERSION,
  DEMO_SEEDED_RECORDS,
} from '@kenelafia/domain/demoData'
import { SINGLETON } from '@kenelafia/domain/identity'
import { __resetWorkspaceRegistryForTests } from '@/app/workspaces'
import { DEMO_CREDENTIALS, DEMO_FACILITIES, demoFacilityCopy } from './config'
import { bootstrapAllDemoFacilities, ensureDemoPatients, healDemoDivergence } from './bootstrap'

const CDB = DEMO_FACILITIES[0]

/**
 * These runtimes INSPECT the seeded database — they assert what bootstrap wrote, they do not
 * simulate a user opening a record. Saying so explicitly is the point of the scope: the default
 * (sign-in) legitimately refuses to read patients, and that refusal is the feature.
 */
const INSPECT: ReadScope = { kind: 'open', reason: 'test: assert what demo bootstrap seeded' }

describe('demo bootstrap', () => {
  beforeEach(async () => {
    await __resetWorkspaceRegistryForTests()
    for (const f of DEMO_FACILITIES) await Dexie.delete(f.dbName)
    try {
      localStorage.removeItem('kenelafia:demo-bootstrap-version')
    } catch {
      /* ignore */
    }
  })

  // Budgeted generously: one facility can take tens of seconds on a loaded shared runner.
  it('provisions the consultation practice', async () => {
    const entries = await bootstrapAllDemoFacilities(true)
    expect(entries).toHaveLength(1)
    expect(entries.map((e) => e.name)).toEqual(
      DEMO_FACILITIES.map((f) => demoFacilityCopy(f.id).siteName),
    )
  }, 420_000)

  it('seeds the consultation demo patients with merge left open', async () => {
    await bootstrapAllDemoFacilities(true)

    const rt = await createRuntime(CDB.dbName, INSPECT)
    try {
      const stored = await rt.db.singletons.get(SINGLETON.demoSeed)
      expect((stored as { version?: number })?.version).toBe(DEMO_SEED_VERSION)
      // EXACT: `>=` would stay green even if a reload failed to purge the old cohort and stacked a
      // second one on top. The demo keeps the Diarra duplicate on purpose (`skipPatientMerge`), so
      // every record created is still active — the curated cohort PLUS the weighted background ANC
      // cohort the live demo seeds.
      expect(await rt.db.patients.where('del').equals(0).count()).toBe(
        DEMO_SEEDED_RECORDS + DEMO_BACKGROUND_PATIENTS,
      )
    } finally {
      rt.db.close()
    }
  }, 300_000)

  it('reuses an existing demo site and skips re-seeding', async () => {
    await bootstrapAllDemoFacilities(true)
    const rt = await createRuntime(CDB.dbName, INSPECT)
    try {
      const reauth = await authenticate(
        rt,
        (await loadSite(rt.db))!,
        DEMO_CREDENTIALS.username,
        DEMO_CREDENTIALS.password,
      )
      expect(reauth).not.toBeNull()
      rt.keyProvider.setDek(reauth!.session.dek)
      const { patients } = await loadActivePatients(rt.db, rt.keyProvider)
      rt.patientIndex.replaceAll(patients)
      const again = await ensureDemoPatients(rt, reauth!.session)
      expect(again.alreadyPresent).toBe(true)
      expect(again.added).toBe(0)
    } finally {
      rt.db.close()
    }
    // Provisioning + re-sealing (PBKDF2 600k): under parallel full-gate load, 90 s was flaky.
  }, 180_000)
})

/**
 * `healDemoDivergence` DESTROYS local databases, so its guard is the reason it is allowed to exist
 * at all — and it is tested as behaviour, not trusted as a comment.
 *
 * No mocking is needed to reach the guard: `VITE_DEMO_BOOTSTRAP` is unset under vitest, exactly as
 * it is in a production build, so this suite runs against the same condition production does. If
 * someone ever makes the guard depend on something weaker, this test is what notices.
 */
describe('healDemoDivergence', () => {
  it('refuses to run outside the demo bundle', async () => {
    await expect(healDemoDivergence()).rejects.toThrow(/démonstration/i)
  })

  it('does not wipe the databases a second time in the same tab', async () => {
    const memory = new Map<string, string>([['kenelafia:demo-boot-heal', '1']])
    const previous = globalThis.sessionStorage
    globalThis.sessionStorage = {
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => {
        memory.set(key, value)
      },
      removeItem: (key) => {
        memory.delete(key)
      },
      clear: () => memory.clear(),
      key: () => null,
      length: 0,
    }
    try {
      const { recoverDemoBootFailure } = await import('./bootstrap')
      const before = await Promise.all(DEMO_FACILITIES.map((f) => Dexie.exists(f.dbName)))
      await expect(recoverDemoBootFailure()).resolves.toBe(false)
      const after = await Promise.all(DEMO_FACILITIES.map((f) => Dexie.exists(f.dbName)))
      expect(after).toEqual(before)
    } finally {
      globalThis.sessionStorage = previous
    }
  })

  it('leaves every demo database untouched when it refuses', async () => {
    const before = await Promise.all(DEMO_FACILITIES.map((f) => Dexie.exists(f.dbName)))
    await healDemoDivergence().catch(() => {})
    const after = await Promise.all(DEMO_FACILITIES.map((f) => Dexie.exists(f.dbName)))
    expect(after).toEqual(before)
  })
})
