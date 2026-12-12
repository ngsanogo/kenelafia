import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { generateDek, importDek } from '@/core/keyvault'
import { loadPatientBundles } from './researchData'

/**
 * The research pipeline vs the read guard — the SECURITY DEFINER case.
 *
 * `research:read` is a right of its own: an account can hold it while otherwise reading no
 * identifying data, yet this pipeline must read identifying rows to strip them. It checks the
 * caller's own `research:read` first, then elevates to do the work, and only de-identified data
 * comes back out.
 *
 * These tests pin both halves: it works for a research-only account, and the elevation does not
 * become a way in for anyone else.
 */

let counter = 0
let rt: AppRuntime
let dbName: string

const seedCtx = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin' as const,
}

beforeEach(async () => {
  dbName = `test-research-guard-${counter++}`
  rt = await createRuntime(dbName)
  rt.keyProvider.setDek(await importDek(generateDek()))
  rt.readGuard.set({ kind: 'open', reason: 'seeding the fixture' })
  await rt.repos.patients.create(
    {
      family: 'Konaté',
      given: ['Aminata'],
      gender: 'female',
      birthDate: '1994-05-02',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    seedCtx,
  )
})

afterEach(async () => {
  rt.db.close()
  await Dexie.delete(dbName)
})

/** An account that holds `research:read` by its role, and whose reading of records was withdrawn. */
const RESEARCH_ONLY = {
  role: 'ItAdmin',
  permissionOverrides: { grant: [], revoke: ['patient:read', 'clinical:read'] },
} as const

describe('research pipeline — research:read builds an export without holding patient:read', () => {
  it('loads bundles for an account whose only clinical-data right is research:read', async () => {
    rt.readGuard.set({ kind: 'session', ctx: RESEARCH_ONLY })
    const bundles = await loadPatientBundles(rt.db, rt.repos, rt.readGuard)
    expect(bundles).toHaveLength(1)
  })

  it('still works for an administrator, who holds the permissions outright', async () => {
    rt.readGuard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
    await expect(loadPatientBundles(rt.db, rt.repos, rt.readGuard)).resolves.toHaveLength(1)
  })
})

describe('research pipeline — the elevation is not a way in', () => {
  it('refuses a role with no research right at all (a cashier cannot mine the base)', async () => {
    rt.readGuard.set({ kind: 'session', ctx: { role: 'Cashier' } })
    await expect(loadPatientBundles(rt.db, rt.repos, rt.readGuard)).rejects.toThrow(/research:read/)
  })

  it('refuses the front desk, who may read patients but has no research mandate', async () => {
    // The point: holding patient:read is not what authorizes the research pipeline.
    rt.readGuard.set({ kind: 'session', ctx: { role: 'MedicalSecretary' } })
    await expect(loadPatientBundles(rt.db, rt.repos, rt.readGuard)).rejects.toThrow(/research:read/)
  })

  it('drops the elevation once done — it does not leave the guard open behind it', async () => {
    rt.readGuard.set({ kind: 'session', ctx: RESEARCH_ONLY })
    await loadPatientBundles(rt.db, rt.repos, rt.readGuard)
    // Back to the account's own rights: no identifying read.
    await expect(rt.db.patients.toArray()).rejects.toThrow(/patient:read/)
  })
})
