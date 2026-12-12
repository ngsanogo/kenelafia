/**
 * Writes sealed, under a session DEK: a repository without one writes in the clear and would
 * read back fields that are sealed in production, hiding failures in the sealed path.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { localConcept } from '@kenelafia/domain/coding'
import { nowIso } from '@/core/clock'
import { ForbiddenError } from '@kenelafia/api-contract'
import { NEUTRAL_CONSULTATION_LINE_LABEL } from '@kenelafia/domain/encounterBilling'
import { seedDefaultTariffs, createInvoice } from './billing'
import {
  billEncounterConsultation,
  EncounterAlreadyBilledError,
  ConsultTariffMissingError,
  findEncounterConsultationInvoice,
  hasEncounterConsultationInvoice,
} from './encounterBilling'
import { markEncounterSensitive } from './clinical'
import { mergePatients } from './patients'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let dbName: string
let patientId: string
let encounterId: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

const noBillingCtx: WriteContext = { ...ctx, role: 'lecteur' as unknown as WriteContext['role'] }

async function seed() {
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  } satisfies SiteSingleton)

  const p = await repos.patients.create(
    {
      family: 'Diallo',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id

  const enc = await repos.encounters.create(
    {
      patientId,
      type: localConcept('CPN1', 'CPN1'),
      status: 'finished',
      periodStart: nowIso(),
    },
    ctx,
  )
  encounterId = enc.id
}

beforeEach(async () => {
  dbName = `test-enc-bill-${dbCounter++}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seed()
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('billEncounterConsultation', () => {
  it('issues a consultation invoice linked to the encounter', async () => {
    await seedDefaultTariffs(db, repos, ctx)
    const inv = await billEncounterConsultation(
      db,
      repos,
      { patientId, encounterId, programId: 'cpn' },
      ctx,
    )
    expect(inv.encounterId).toBe(encounterId)
    expect(inv.lines).toHaveLength(1)
    expect(inv.lines[0].tariffCode).toBe('CONSULT-CPN')
    expect(await hasEncounterConsultationInvoice(db, encounterId)).toBe(true)
    expect((await findEncounterConsultationInvoice(db, encounterId))?.id).toBe(inv.id)
  })

  it('applies the cover of the record that absorbed the one the visit was noted on', async () => {
    await seedDefaultTariffs(db, repos, ctx)
    const survivor = await repos.patients.create(
      {
        family: 'Diallo',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
        coverage: { type: 'amo', payer: 'CANAM', ratePercent: 80 },
      },
      ctx,
    )
    await mergePatients(db, repos, survivor.id, patientId, ctx)
    const inv = await billEncounterConsultation(
      db,
      repos,
      { patientId, encounterId, programId: 'cpn' },
      ctx,
    )
    expect(inv.coverageSnapshot).toMatchObject({ type: 'amo', ratePercent: 80 })
  })

  it('stores the neutral consultation label when the visit is sensitive (CAI-09)', async () => {
    await seedDefaultTariffs(db, repos, ctx)
    await markEncounterSensitive(db, repos, encounterId, true, ctx)
    const inv = await billEncounterConsultation(
      db,
      repos,
      { patientId, encounterId, programId: 'cpn' },
      ctx,
    )
    expect(inv.lines[0].label).toBe(NEUTRAL_CONSULTATION_LINE_LABEL)
    expect(inv.lines[0].tariffCode).toBe('CONSULT-CPN')
  })

  it('refuses a second invoice for the same encounter', async () => {
    await seedDefaultTariffs(db, repos, ctx)
    await billEncounterConsultation(db, repos, { patientId, encounterId, programId: 'cpn' }, ctx)
    await expect(
      billEncounterConsultation(db, repos, { patientId, encounterId, programId: 'cpn' }, ctx),
    ).rejects.toBeInstanceOf(EncounterAlreadyBilledError)
  })

  it('refuses when the tariff is missing from the grid', async () => {
    await expect(
      billEncounterConsultation(db, repos, { patientId, encounterId, programId: 'cpn' }, ctx),
    ).rejects.toBeInstanceOf(ConsultTariffMissingError)
  })

  it('enforces RBAC billing:manage', async () => {
    await seedDefaultTariffs(db, repos, ctx)
    await expect(
      billEncounterConsultation(db, repos, { patientId, encounterId, programId: 'cpn' }, noBillingCtx),
    ).rejects.toBeInstanceOf(ForbiddenError)
  })

  it('does not treat void invoices as blocking re-bill (edge: only issued count)', async () => {
    await seedDefaultTariffs(db, repos, ctx)
    const voided = await createInvoice(
      db,
      repos,
      {
        patientId,
        encounterId,
        lines: [{ label: 'Old', category: 'consultation', unitPriceXof: 1000, quantity: 1 }],
      },
      ctx,
    )
    await repos.invoices.update(
      voided.id,
      { status: 'void', voidedAt: nowIso(), voidReason: 'test' },
      ctx,
    )
    const inv = await billEncounterConsultation(
      db,
      repos,
      { patientId, encounterId, programId: 'cpn' },
      ctx,
    )
    expect(inv.status).toBe('issued')
  })
})
