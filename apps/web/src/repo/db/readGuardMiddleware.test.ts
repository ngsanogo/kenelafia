import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { ForbiddenError } from '@kenelafia/api-contract'
import { ReadForbiddenError, SIGN_IN_SCOPE } from '@/auth/readGuard'
import { ENTITY_TABLE } from './schema'
import { TABLE_READ_PERMISSION } from './readGuardMiddleware'
import { ENTITY_READ_PERMISSION } from '@/repo/sealOptions'
import { generateDek, importDek } from '@/core/keyvault'

/**
 * Database-layer read authorization — the browser counterpart of the server's RLS.
 *
 * The tests below read `db.<table>` directly, the same raw-Dexie door every call site without a
 * Repository uses, so a dropped middleware goes red here.
 *
 * Mirrors `apps/sync-api/src/tenancy/tenantIsolation.test.ts`: coverage is enumerated from the
 * SSOT rather than a hand-kept list, so a new sealed entity cannot arrive unprotected silently.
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
  dbName = `test-read-mw-${counter++}`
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

describe('read guard middleware — a RAW table read is authorized too', () => {
  it('refuses a direct db.patients.toArray() the role may not do (the 34-module bypass)', async () => {
    rt.readGuard.set({ kind: 'session', ctx: { role: 'DataEngineer' } })
    await expect(rt.db.patients.toArray()).rejects.toThrow(ForbiddenError)
  })

  it('refuses a direct db.patients.get()', async () => {
    rt.readGuard.set({ kind: 'session', ctx: { role: 'DataEngineer' } })
    await expect(rt.db.patients.get('whatever')).rejects.toThrow(ForbiddenError)
  })

  it('refuses a where() query — the shape every repo module actually uses', async () => {
    rt.readGuard.set({ kind: 'session', ctx: { role: 'DataEngineer' } })
    await expect(rt.db.patients.where('del').equals(0).toArray()).rejects.toThrow(ForbiddenError)
  })

  it('refuses count(), which leaks a population size without reading a row', async () => {
    rt.readGuard.set({ kind: 'session', ctx: { role: 'DataEngineer' } })
    await expect(rt.db.patients.count()).rejects.toThrow(ForbiddenError)
  })

  it('refuses each() — a cursor walk is a read like any other', async () => {
    rt.readGuard.set({ kind: 'session', ctx: { role: 'DataEngineer' } })
    await expect(rt.db.patients.each(() => {})).rejects.toThrow(ForbiddenError)
  })

  it('allows the same raw read for a role that holds the permission', async () => {
    rt.readGuard.set({ kind: 'session', ctx: { role: 'Physician' } })
    await expect(rt.db.patients.toArray()).resolves.toHaveLength(1)
  })

  it('refuses every read while nobody is signed in (sign-in scope)', async () => {
    rt.readGuard.set(SIGN_IN_SCOPE)
    await expect(rt.db.patients.toArray()).rejects.toThrow(ReadForbiddenError)
  })
})

describe('read guard middleware — what it must NOT break', () => {
  it('lets the sync engine drain its bookkeeping tables with no session open', async () => {
    rt.readGuard.set(SIGN_IN_SCOPE)
    // changeLog carries the outbox state and no permission of its own: push must drain it with
    // nobody signed in. Guarding it would stall sync on every locked station.
    await expect(rt.db.changeLog.toArray()).resolves.toBeDefined()
  })

  it('lets writes through: a write path reads its own row back', async () => {
    rt.readGuard.set({ kind: 'session', ctx: { role: 'Physician' } })
    const p = await rt.repos.patients.create(
      {
        family: 'Diarra',
        given: ['Fanta'],
        gender: 'female',
        birthDate: '1988-03-11',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      seedCtx,
    )
    await expect(
      rt.repos.patients.update(p.id, { family: 'Diarra-Traoré' }, seedCtx),
    ).resolves.toBeDefined()
  })
})

describe('read guard middleware — coverage is derived, not hand-kept', () => {
  it('every entity carrying a read permission has its TABLE guarded', () => {
    const offenders = Object.entries(ENTITY_READ_PERMISSION)
      .map(([kind]) => ENTITY_TABLE[kind as keyof typeof ENTITY_TABLE])
      .filter((table) => TABLE_READ_PERMISSION[table] == null)
    // A failure here means an entity declares a read permission that the database layer does not
    // enforce — reachable by any direct query. Fix the mapping, never the expectation.
    expect(offenders).toEqual([])
  })

  it('the guarded set points at real tables (no rotting entry)', () => {
    // Derived from the actual schema, not `ENTITY_TABLE`: some guarded tables (e.g. attachmentBlobs)
    // are real Dexie stores that are not syncable entities, so an ENTITY_TABLE-only check would
    // wrongly flag them. A guarded table that does not exist on the schema is still caught.
    const real = new Set(rt.db.tables.map((t) => t.name))
    for (const table of Object.keys(TABLE_READ_PERMISSION)) {
      expect(real).toContain(table)
    }
  })
})

describe('read guard middleware — non-entity PHI tables are guarded too (#348)', () => {
  it('refuses a direct db.attachmentBlobs read for a role without clinical:read', async () => {
    // A role without clinical:read (the till) must never reach the raw imaging bytes,
    // even though it reads the patient's identity. Oracle: dropping attachmentBlobs from
    // TABLE_READ_PERMISSION lets this read through.
    rt.readGuard.set({ kind: 'session', ctx: { role: 'Cashier' } })
    await expect(rt.db.attachmentBlobs.get('any-id')).rejects.toThrow(ForbiddenError)
  })

  it('refuses a where()/toArray() over the blob bytes for the same role', async () => {
    rt.readGuard.set({ kind: 'session', ctx: { role: 'Cashier' } })
    await expect(rt.db.attachmentBlobs.toArray()).rejects.toThrow(ForbiddenError)
  })

  it('allows the blob read for a role holding clinical:read', async () => {
    rt.readGuard.set({ kind: 'session', ctx: { role: 'Physician' } })
    await expect(rt.db.attachmentBlobs.toArray()).resolves.toBeDefined()
  })
})
