import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { ForbiddenError } from '@kenelafia/api-contract'
import { PROCEDURE_CATALOG, findProcedure, searchProcedures } from '@/clinical/procedureCatalog'
import { DEFAULT_TARIFFS } from '@kenelafia/domain/billingCatalog'
import {
  recordProcedure,
  listPatientProcedures,
  tariffCodeFor,
  UnknownProcedureCodeError,
} from './procedures'

let db: KenelafiaDB
let repos: Repositories
let counter = 0
let patientId: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Actes',
    codePrefix: 'ACT',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

beforeEach(async () => {
  db = openDb(`test-procedures-${counter++}`)
  // With a DEK: without a key the sealed fields read back in the clear and the sealing oracle
  // below would pass over a broken repository ("a benchmark without a key").
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite()
  const p = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Fatoumata'],
      gender: 'female',
      birthDate: '1992-03-04',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})
afterEach(async () => {
  await db.delete()
})

describe('recordProcedure', () => {
  it('records a completed act and freezes label + category from the catalogue', async () => {
    const act = await recordProcedure(db, repos, { patientId, code: 'ACT-SUTURE' }, ctx)
    expect(act.status).toBe('completed')
    expect(act.label).toBe('Suture de plaie')
    expect(act.category).toBe('minor-surgery')
    // Attribution defaults to the acting user, not left empty.
    expect(act.performerId).toBe(ctx.userId)
  })

  it('seals the act code and every clinical detail at rest', async () => {
    const act = await recordProcedure(
      db,
      repos,
      { patientId, code: 'ACT-CESARIENNE', outcome: 'Nouveau-né vivant, Apgar 9', bodySite: 'Abdomen' },
      ctx,
    )
    const raw = await db.procedures.get(act.id)
    expect(raw?.enc, 'the row must carry an encrypted envelope').toBeTruthy()
    expect(raw?.code, 'the act code must NOT be in cleartext').toBeUndefined()
    expect(raw?.label, 'the label must NOT be in cleartext').toBeUndefined()
    expect(raw?.outcome, 'the outcome must NOT be in cleartext').toBeUndefined()
    // The four declared clearKeys stay readable — they are what the indexes are built on.
    expect(raw?.patientId).toBe(patientId)
    expect(raw?.status).toBe('completed')
    expect(raw?.performedAt).toBeTruthy()
    // Hydrated through the DEK, everything is back.
    const hydrated = await repos.procedures.get(act.id)
    expect(hydrated?.code).toBe('ACT-CESARIENNE')
    expect(hydrated?.outcome).toBe('Nouveau-né vivant, Apgar 9')
  })

  it('REFUSES an unknown code rather than storing an act nobody can read back', async () => {
    await expect(
      recordProcedure(db, repos, { patientId, code: 'ACT-INVENTE' }, ctx),
    ).rejects.toBeInstanceOf(UnknownProcedureCodeError)
    expect(await db.procedures.count()).toBe(0)
  })

  it('refuses a caller without clinical:write', async () => {
    // A Cashier holds billing permissions but no clinical write — the exact separation this entity
    // exists to make possible (the act is not its invoice).
    const cashier: WriteContext = { ...ctx, userId: 'cash-1', role: 'Cashier' }
    await expect(
      recordProcedure(db, repos, { patientId, code: 'ACT-SUTURE' }, cashier),
    ).rejects.toBeInstanceOf(ForbiddenError)
  })
})

describe('listing', () => {
  it('lists a patient history most recent first', async () => {
    await recordProcedure(
      db,
      repos,
      { patientId, code: 'ACT-PANSEMENT', performedAt: '2026-07-01T10:00:00.000Z' },
      ctx,
    )
    await recordProcedure(
      db,
      repos,
      { patientId, code: 'ACT-SUTURE', performedAt: '2026-07-15T10:00:00.000Z' },
      ctx,
    )
    const history = await listPatientProcedures(db, repos, patientId)
    expect(history.map((p) => p.code)).toEqual(['ACT-SUTURE', 'ACT-PANSEMENT'])
  })
})

describe('catalogue', () => {
  it('has unique codes', () => {
    const codes = PROCEDURE_CATALOG.map((p) => p.code)
    expect(new Set(codes).size).toBe(codes.length)
  })

  it('every tariffCode it references EXISTS in the tariff seed', () => {
    // A dangling tariff link would silently bill nothing while looking wired.
    const known = new Set(DEFAULT_TARIFFS.map((t) => t.code))
    const dangling = PROCEDURE_CATALOG.filter((p) => p.tariffCode && !known.has(p.tariffCode))
    expect(dangling.map((p) => `${p.code} → ${p.tariffCode}`)).toEqual([])
  })

  it('covers the obstetric acts a delivery room performs', () => {
    // Sentinel: the delivery act itself must be in the catalogue.
    expect(findProcedure('ACT-ACCOUCHEMENT-VOIE-BASSE')).toBeDefined()
    expect(PROCEDURE_CATALOG.filter((p) => p.category === 'obstetric').length).toBeGreaterThan(10)
  })

  it('searches accent- and apostrophe-insensitively', () => {
    // A keyboard with no dead keys must still reach « Épisiotomie » and « Incision et drainage d’abcès ».
    expect(searchProcedures('episiotomie').map((p) => p.code)).toEqual(['ACT-EPISIOTOMIE'])
    expect(searchProcedures("d'abces").map((p) => p.code)).toEqual(['ACT-INCISION-DRAINAGE'])
  })

  it('suggests the tariff without the act being billed automatically', () => {
    expect(tariffCodeFor({ code: 'ACT-SUTURE' })).toBe('ACTE-SUTURE')
    // An act the catalogue attaches no price to is still perfectly recordable.
    expect(tariffCodeFor({ code: 'ACT-ACCOUCHEMENT-VOIE-BASSE' })).toBeUndefined()
  })
})
