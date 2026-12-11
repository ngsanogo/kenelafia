import { beforeEach, describe, expect, it } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { openPregnancy, OngoingPregnancyExistsError, PregnancyEntryError } from './pregnancy'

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
    name: 'Maternité',
    codePrefix: 'MAT',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

beforeEach(async () => {
  db = openDb(`test-pregnancy-${counter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek())) // sealed bench — plaintext writes would be a false green
  repos = makeRepositories(db, kp)
  await seedSite()
  const p = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Fatoumata'],
      gender: 'female',
      birthDate: '1996-02-20',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})

describe('openPregnancy — retrospective entry (issue #248)', () => {
  it('opens a COMPLETED pregnancy from a reported delivery, LMP reconstructed and uncertain', async () => {
    const preg = await openPregnancy(
      db,
      repos,
      patientId,
      { reportedDelivery: { deliveryDate: '2026-01-01', weeksAtDelivery: 39 } },
      ctx,
    )
    expect(preg.status).toBe('completed')
    expect(preg.lmpCertain).toBe(false)
    expect(preg.deliveryDate).toBe('2026-01-01')
    // Independent oracle: a delivery at 39 weeks against a 280-day (40-week) term has its EDD one
    // week after the delivery — edd = lmp + 280 = (delivery − 39×7) + 280 = delivery + 7.
    expect(preg.edd).toBe('2026-01-08')
    // LMP is a real date strictly before the delivery it was derived from.
    expect(preg.lmp).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(preg.lmp! < preg.deliveryDate!).toBe(true)
    expect(preg.eddMethod).toBe('lmp')
  })

  it('coexists with a current ongoing pregnancy — it does not consult the single-ongoing invariant', async () => {
    await openPregnancy(db, repos, patientId, { lmp: '2025-11-01', lmpCertain: true }, ctx)
    // Entering a past pregnancy must not be blocked by the current one.
    const past = await openPregnancy(
      db,
      repos,
      patientId,
      { reportedDelivery: { deliveryDate: '2024-03-10', weeksAtDelivery: 40 } },
      ctx,
    )
    expect(past.status).toBe('completed')
    // But a second current pregnancy is still refused.
    await expect(
      openPregnancy(db, repos, patientId, { lmp: '2026-02-01', lmpCertain: true }, ctx),
    ).rejects.toBeInstanceOf(OngoingPregnancyExistsError)
  })

  it('carries N distinct prior pregnancies for the same woman', async () => {
    await openPregnancy(
      db,
      repos,
      patientId,
      { reportedDelivery: { deliveryDate: '2022-06-01', weeksAtDelivery: 38 } },
      ctx,
    )
    await openPregnancy(
      db,
      repos,
      patientId,
      { reportedDelivery: { deliveryDate: '2024-09-15', weeksAtDelivery: 41 } },
      ctx,
    )
    const rows = await db.pregnancies.where('[del+patientId]').equals([0, patientId]).toArray()
    expect(rows).toHaveLength(2)
    expect(rows.every((r) => r.status === 'completed')).toBe(true)
  })

  it('rejects providing both a certain LMP and a reported delivery', async () => {
    await expect(
      openPregnancy(
        db,
        repos,
        patientId,
        { lmp: '2025-01-01', reportedDelivery: { deliveryDate: '2025-10-01', weeksAtDelivery: 39 } },
        ctx,
      ),
    ).rejects.toBeInstanceOf(PregnancyEntryError)
  })

  it('rejects a reported delivery that is not obstetrically usable (below viability)', async () => {
    await expect(
      openPregnancy(
        db,
        repos,
        patientId,
        { reportedDelivery: { deliveryDate: '2026-01-01', weeksAtDelivery: 12 } },
        ctx,
      ),
    ).rejects.toBeInstanceOf(PregnancyEntryError)
  })

  it('still opens a current pregnancy the ordinary way', async () => {
    const preg = await openPregnancy(db, repos, patientId, { lmp: '2026-01-01', lmpCertain: true }, ctx)
    expect(preg.status).toBe('ongoing')
    expect(preg.lmpCertain).toBe(true)
  })
})
