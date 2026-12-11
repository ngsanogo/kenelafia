import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { generateDek, importDek } from '@/core/keyvault'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { startEncounter } from '@/repo/clinical'
import type { WriteContext } from '@/repo/repository'
import { ForbiddenError } from '@kenelafia/api-contract'
import { ReadGuard, ReadForbiddenError, SIGN_IN_SCOPE } from './readGuard'

/**
 * Read-side RBAC: pins the fail-closed default, the system/session/open scopes, and that this is
 * advisory, not a security boundary (see `readGuard.ts` for why).
 */

let dbCounter = 0
let db: KenelafiaDB
let dbName: string
let repos: Repositories
let readGuard: ReadGuard
let patientId: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

beforeEach(async () => {
  dbName = `test-read-guard-${dbCounter++}`
  db = openDb(dbName)
  const keyProvider = new SessionKeyProvider()
  keyProvider.setDek(await importDek(generateDek()))
  readGuard = new ReadGuard()
  repos = makeRepositories(db, keyProvider, readGuard)

  // Seed under an explicit test scope: what we test is reading back, not writing.
  readGuard.set({ kind: 'open', reason: 'seeding the fixture' })
  const patient = await repos.patients.create(
    {
      family: 'Konaté',
      given: ['Aminata'],
      gender: 'female',
      birthDate: '1994-05-02',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = patient.id
  await startEncounter(
    db,
    repos,
    { patientId, typeCode: 'CPN1', typeLabel: '1re CPN', at: '2026-04-01' },
    ctx,
  )
})

afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

function session(role: WriteContext['role'], permissionOverrides?: object) {
  readGuard.set({ kind: 'session', ctx: { role, ...(permissionOverrides ?? {}) } })
}

describe('ReadGuard — refuses reads the role has no right to', () => {
  it('a role without patient:read cannot read a patient record', async () => {
    session('DataEngineer') // 'warehouse:read' only — no 'patient:read'
    await expect(repos.patients.get(patientId)).rejects.toThrow(ForbiddenError)
  })

  it('a cashier cannot read a clinical encounter', async () => {
    session('Cashier') // patient:read + billing — no 'clinical:read'
    await expect(repos.encounters.listActive()).rejects.toThrow(ForbiddenError)
  })

  it('the front desk reads patients but NOT their clinical records', async () => {
    session('MedicalSecretary') // patient:read, no clinical:read
    await expect(repos.patients.get(patientId)).resolves.toMatchObject({
      id: patientId,
      family: 'Konaté',
      given: ['Aminata'],
    })
    await expect(repos.encounters.listActive()).rejects.toThrow(ForbiddenError)
  })

  it('the refusal names the missing permission and the role (auditable error)', async () => {
    session('DataEngineer')
    await expect(repos.patients.get(patientId)).rejects.toThrow(/patient:read/)
  })

  it('listActive is guarded too, not only get (a list leaks as much as a read)', async () => {
    session('DataEngineer')
    await expect(repos.patients.listActive()).rejects.toThrow(ForbiddenError)
  })
})

describe('ReadGuard — Patient projection after hydrate', () => {
  it('front-desk role does not see clinical stub fields even when enc is local', async () => {
    readGuard.set({ kind: 'open', reason: 'seed clinical stub on sealed patient' })
    await repos.patients.update(
      patientId,
      { allergiesSummary: 'pénicilline', bloodGroup: 'O' } as never,
      ctx,
    )
    session('MedicalSecretary')
    const row = await repos.patients.get(patientId)
    expect(row?.family).toBe('Konaté')
    expect(row?.allergiesSummary).toBeUndefined()
    expect(row?.bloodGroup).toBeUndefined()
    expect((row as { enc?: unknown } | undefined)?.enc).toBeUndefined()
  })

  it('technical support sees clinical stub without identity', async () => {
    readGuard.set({ kind: 'open', reason: 'seed clinical stub on sealed patient' })
    await repos.patients.update(
      patientId,
      { allergiesSummary: 'pénicilline', bloodGroup: 'O' } as never,
      ctx,
    )
    session('TechnicalSupport')
    const row = await repos.patients.get(patientId)
    expect(row?.family).toBeUndefined()
    expect(row?.allergiesSummary).toBe('pénicilline')
    expect(row?.bloodGroup).toBe('O')
  })
})

describe('ReadGuard — allows what the role is entitled to', () => {
  it('a doctor reads patients and clinical records', async () => {
    session('Physician')
    await expect(repos.patients.get(patientId)).resolves.toMatchObject({
      id: patientId,
      family: 'Konaté',
    })
    const encounters = await repos.encounters.listActive()
    expect(encounters).toHaveLength(1)
    expect(encounters[0].patientId).toBe(patientId)
  })

  it('a per-user grant overrides the role (permissionOverrides are honoured)', async () => {
    session('DataEngineer', { permissionOverrides: { grant: ['patient:read'] } })
    await expect(repos.patients.get(patientId)).resolves.toMatchObject({
      id: patientId,
      family: 'Konaté',
    })
  })

  it('a per-user revoke overrides the role (a doctor can be denied a read)', async () => {
    session('Physician', { permissionOverrides: { revoke: ['patient:read'] } })
    await expect(repos.patients.get(patientId)).rejects.toThrow(ForbiddenError)
  })
})

describe('ReadGuard — fail-CLOSED: an un-armed guard is not an open door', () => {
  it('refuses every read when no scope was ever set (forgetting to arm denies, never leaks)', async () => {
    readGuard.set(null)
    await expect(repos.patients.get(patientId)).rejects.toThrow(ReadForbiddenError)
  })

  it('a brand-new guard starts closed', async () => {
    const fresh = makeRepositories(db, new SessionKeyProvider(), new ReadGuard())
    await expect(fresh.patients.get(patientId)).rejects.toThrow(ReadForbiddenError)
  })

  it('signing out returns to the sign-in scope, which reads no medical record', async () => {
    session('Physician')
    await expect(repos.patients.get(patientId)).resolves.toBeTruthy()
    readGuard.set(SIGN_IN_SCOPE)
    await expect(repos.patients.get(patientId)).rejects.toThrow(ReadForbiddenError)
  })
})

describe('ReadGuard — the system scope is narrow, not a blanket bypass', () => {
  it('the sign-in scope lists accounts and NOTHING else', async () => {
    readGuard.set(SIGN_IN_SCOPE)
    // What the sign-in screen legitimately needs…
    await expect(repos.users.listActive()).resolves.toBeTruthy()
    // …and what it must never reach, even though both are "pre-session" reads.
    await expect(repos.patients.get(patientId)).rejects.toThrow(ReadForbiddenError)
  })

  it('a system scope refuses any permission it did not explicitly list', async () => {
    readGuard.set({
      kind: 'system',
      reason: 'sync engine: drain the outbox',
      permits: ['clinical:read'],
    })
    await expect(repos.encounters.listActive()).resolves.toBeTruthy()
    await expect(repos.patients.get(patientId)).rejects.toThrow(ReadForbiddenError)
  })

  it('the refusal names the scope, so an unexplained elevation is traceable', async () => {
    readGuard.set({ kind: 'system', reason: 'demo seeding', permits: [] })
    await expect(repos.patients.get(patientId)).rejects.toThrow(/demo seeding/)
  })
})

describe('ReadGuard — an elevation adds permissions, it never removes them', () => {
  /**
   * The elevation attachment sync runs under: exactly the two tables it reads, and nothing else.
   * Its `permits` deliberately excludes `patient:read`, which is what makes these tests meaningful.
   */
  const ATTACHMENT_SYNC = {
    kind: 'system',
    reason: 'attachment sync: upload/download scans on the application’s behalf',
    permits: ['clinical:read', 'admin:users'],
  } as const

  it('does NOT deny the signed-in user a read their role allows (the Billing crash)', async () => {
    // The elevation must extend the session's permissions, not overwrite them: overwriting would
    // throw ReadForbiddenError for a permission the signed-in user actually holds.
    session('Physician')
    await readGuard.runAsSystem(ATTACHMENT_SYNC, async () => {
      await expect(repos.patients.get(patientId)).resolves.toBeTruthy()
    })
  })

  it('grants the background job a permission the signed-in user does not hold', async () => {
    // A cashier holds no clinical:read; sync must still reach attachments on the app's behalf.
    session('Cashier')
    await expect(repos.encounters.listActive()).rejects.toThrow(ForbiddenError)
    await readGuard.runAsSystem(ATTACHMENT_SYNC, async () => {
      await expect(repos.encounters.listActive()).resolves.toBeTruthy()
    })
  })

  it('restores the previous authority when the elevation ends', async () => {
    session('Cashier')
    await readGuard.runAsSystem(ATTACHMENT_SYNC, () => Promise.resolve(undefined))
    await expect(repos.encounters.listActive()).rejects.toThrow(ForbiddenError)
  })

  it('refuses what NEITHER the session NOR the elevation allows', async () => {
    // Additive must not mean permissive: a permission nobody holds is still refused.
    session('Cashier')
    await readGuard.runAsSystem(ATTACHMENT_SYNC, async () => {
      // `stockItems` needs pharmacy:write — held by neither the cashier nor the sync elevation.
      await expect(repos.stockItems.listActive()).rejects.toThrow(/not authorized for role/)
    })
  })

  it('keeps an outer elevation in force while an inner one runs and ends', async () => {
    const inner = {
      kind: 'system',
      reason: 'nested: narrower job',
      permits: [],
    } as const
    readGuard.set(SIGN_IN_SCOPE)
    await readGuard.runAsSystem(ATTACHMENT_SYNC, async () => {
      await readGuard.runAsSystem(inner, async () => {
        // The outer elevation still grants — the inner one adds nothing and takes nothing away.
        await expect(repos.encounters.listActive()).resolves.toBeTruthy()
      })
      await expect(repos.encounters.listActive()).resolves.toBeTruthy()
    })
  })

  it('an elevation that ends out of order does not cancel one still running', async () => {
    // Two background jobs overlap — sync finishes while the export is mid-flight. Popping by
    // depth instead of identity would silently strip the export's authority.
    const exporting = {
      kind: 'system',
      reason: 'backup export',
      permits: ['clinical:read'],
    } as const
    readGuard.set(SIGN_IN_SCOPE)

    let releaseSync = (): void => {}
    const syncBlocked = new Promise<void>((resolve) => {
      releaseSync = resolve
    })
    const sync = readGuard.runAsSystem(ATTACHMENT_SYNC, () => syncBlocked)

    await readGuard.runAsSystem(exporting, async () => {
      releaseSync()
      await sync // the inner-started elevation ends first
      await expect(repos.encounters.listActive()).resolves.toBeTruthy()
    })
  })

  it('with no session at all, an undeclared permission still names the elevation', async () => {
    readGuard.set(null)
    await readGuard.runAsSystem(ATTACHMENT_SYNC, async () => {
      await expect(repos.patients.get(patientId)).rejects.toThrow(/attachment sync/)
    })
  })
})
