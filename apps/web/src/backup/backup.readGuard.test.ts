import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { assertBreakGlassEligible, ForbiddenError } from '@kenelafia/api-contract'
import { exportBackup } from './backup'
import { generateDek, importDek } from '@/core/keyvault'

/**
 * Backup vs the read guard, and the break-glass promise.
 *
 * A backup reads the WHOLE database by nature. Enforcing reads in the Dexie layer puts two things
 * at stake:
 *
 *  1. Break-glass must stay real: `data:export` is break-glass eligible so a role without it can
 *     still export in an emergency, with a traced justification. `BACKUP_READ_SCOPE` grants exactly
 *     the read permissions the export needs — without it, a Cashier (who holds `patient:read` but
 *     no `clinical:read`) would unlock the button only to have the first clinical read throw, for
 *     the very role the emergency exists to serve.
 *  2. `assertBreakGlassEligible` enforces which permissions break-glass may grant: administration
 *     (`settings:write`, `user:manage`) stays a HARD refusal, as code rather than prose.
 */

let counter = 0
let rt: AppRuntime
let dbName: string

beforeEach(async () => {
  dbName = `test-backup-guard-${counter++}`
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
    { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'ItAdmin' },
  )
})

afterEach(async () => {
  rt.db.close()
  await Dexie.delete(dbName)
})

describe('backup — reads the whole base under a named elevation, not under the operator', () => {
  it('exports for an administrator, who holds data:export outright', async () => {
    rt.readGuard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
    const out = await exportBackup(
      rt.db,
      'device-1',
      'passphrase-solide',
      new Date().toISOString(),
      rt.readGuard,
    )
    expect(out.bundle.payload.patients).toHaveLength(1)
  })

  it('exports for a Cashier in break-glass — the emergency actually works', async () => {
    // Without BACKUP_READ_SCOPE, patient:read alone cannot read `encounters`: the export would
    // throw and break-glass would promise what it cannot deliver.
    rt.readGuard.set({ kind: 'session', ctx: { role: 'Cashier' } })
    const out = await exportBackup(
      rt.db,
      'device-1',
      'passphrase-solide',
      new Date().toISOString(),
      rt.readGuard,
    )
    expect(out.bundle.payload.patients).toHaveLength(1)
  })

  it('drops the elevation afterwards — the export is not a door left open', async () => {
    rt.readGuard.set({ kind: 'session', ctx: { role: 'Cashier' } })
    await exportBackup(rt.db, 'device-1', 'passphrase-solide', new Date().toISOString(), rt.readGuard)
    await expect(rt.db.encounters.toArray()).rejects.toThrow(/clinical:read/)
  })
})

describe('break-glass eligibility is enforced, not merely documented', () => {
  it('allows the eligible permissions (§4.1/§7.2)', () => {
    expect(() => assertBreakGlassEligible('data:export', 'Cashier')).not.toThrow()
    expect(() => assertBreakGlassEligible('patient:merge', 'Cashier')).not.toThrow()
    expect(() => assertBreakGlassEligible('research:export', 'Cashier')).not.toThrow()
  })

  it('keeps administration a HARD refusal: no emergency grants settings:write or user:manage', () => {
    expect(() => assertBreakGlassEligible('settings:write', 'Cashier')).toThrow(ForbiddenError)
    expect(() => assertBreakGlassEligible('user:manage', 'Cashier')).toThrow(ForbiddenError)
  })
})
