import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { generateDek, importDek } from '@/core/keyvault'
import { resealJournals, RESEAL_JOURNALS_SCOPE } from './resealJournals'
import { ReadForbiddenError, ReadGuard } from '@/auth/readGuard'
import { CONSULTATION_ROLES } from '@kenelafia/api-contract'

/**
 * Pins that the unlock re-seal sweep runs on the database's behalf, not the signed-in user's:
 * under the user's own scope, a role without an entity's read permission would hit a
 * `ForbiddenError` during boot, which `App` turns into a fatal failure to open the app. The sweep
 * elevates explicitly instead, and hands the scope back. The fixture below leaves a journal patch
 * mid-seal, as a power cut would.
 */

let counter = 0
let rt: AppRuntime
let dbName: string

const seedCtx = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'Physician' as const,
}

beforeEach(async () => {
  dbName = `test-reseal-guard-${counter++}`
  rt = await createRuntime(dbName)
  rt.keyProvider.setDek(await importDek(generateDek()))
  rt.readGuard.set({ kind: 'open', reason: 'seeding the fixture' })
  // The power cut: the post-transaction seal of the journal patch never reaches the disk.
  vi.spyOn(rt.db.changeLog, 'update').mockImplementation(
    () => new Promise(() => {}) as ReturnType<typeof rt.db.changeLog.update>,
  )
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
  vi.restoreAllMocks()
})

afterEach(async () => {
  rt.db.close()
  await Dexie.delete(dbName)
})

describe('unlock re-seal sweep — every role can open the application', () => {
  // Every job a facility assigns; the Cashier and the TechnicalSupport do not hold patient:read.
  it.each(CONSULTATION_ROLES)('a %s can complete the sweep', async (role) => {
    rt.readGuard.set({ kind: 'session', ctx: { role } })
    await expect(resealJournals(rt.db, rt.keyProvider, rt.readGuard)).resolves.toEqual({
      changelogSealed: 1,
      accessLogSealed: 0,
    })
  })

  it('the sweep HANDS THE SCOPE BACK — the elevation does not leak past it', async () => {
    // The guard holds a single mutable scope: an elevation that forgot to restore would leave the
    // whole UI running as system for the rest of the session — worth the one assertion to rule out.
    const scope = { kind: 'session', ctx: { role: 'Cashier' } } as const
    rt.readGuard.set(scope)
    await resealJournals(rt.db, rt.keyProvider, rt.readGuard)
    expect(rt.readGuard.current()).toEqual(scope)
  })

  it('the elevation does NOT become a way in: a TechnicalSupport still cannot read the identity', async () => {
    // The sweep may read `patients`; TechnicalSupport may not (clinical stub only). Proving the
    // elevation is scoped to the sweep and not to the session is the whole difference between a
    // SECURITY DEFINER and a backdoor.
    rt.readGuard.set({ kind: 'session', ctx: { role: 'TechnicalSupport' } })
    await resealJournals(rt.db, rt.keyProvider, rt.readGuard)
    await expect(rt.repos.consents.listActive()).rejects.toThrow(/patient:read/)
  })
})

describe('unlock re-seal sweep — the elevation grants only what the sweep reads (#348)', () => {
  /**
   * The elevation is ambient while the sweep awaits, so a concurrent UI read gets these
   * permissions added to its own. Pins both directions: the exact permission list the swept
   * tables require, and a permission outside it that stays refused.
   */
  it('declares exactly the read permissions of the entity tables, and nothing else', () => {
    expect([...RESEAL_JOURNALS_SCOPE.permits].sort()).toEqual([
      'admin:sync', // debugRecords
      'billing:read', // tariffs, invoices, payments, cash closings
      'clinical:read', // the clinical record and attachment metadata
      'patient:read', // patients, consents, appointments, scheduling
      'pharmacy:write', // stockItems, stockMovements
    ])
  })

  it('a concurrent reader inside the elevation gains patient:read (swept) but NOT admin:users (unsealed)', async () => {
    const guard = new ReadGuard()
    // A base that grants nothing, so any permission that passes came from the elevation alone.
    guard.set({ kind: 'system', reason: 'test: base grants nothing', permits: [] })
    await guard.runAsSystem(RESEAL_JOURNALS_SCOPE, () => {
      // The sweep may read `patients`, so the elevation grants patient:read to whoever looks meanwhile…
      expect(() => guard.assert('patient:read')).not.toThrow()
      // …but `users` is not sealed, the sweep never reads it, so admin:users is not handed out.
      expect(() => guard.assert('admin:users')).toThrow(ReadForbiddenError)
      return Promise.resolve()
    })
    // Once the sweep returns, even patient:read is refused again: the widening lasts only the await.
    expect(() => guard.assert('patient:read')).toThrow(ReadForbiddenError)
  })
})
