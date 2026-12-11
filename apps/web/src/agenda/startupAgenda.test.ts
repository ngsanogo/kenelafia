import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { generateDek, importDek } from '@/core/keyvault'
import { appointmentTypeLabel } from '@/ui/appointment/appointmentLabels'
import { listTariffs } from '@/repo/billing'
import { listMotives } from '@/repo/visitMotives'
import { seedStartupMotivesAndTariffs } from './startupAgenda'

let rt: AppRuntime
let dbName: string

const ctx = { siteId: 'site-1', deviceId: 'device-1', userId: 'u-admin', role: 'ItAdmin' as const }

beforeEach(async () => {
  dbName = `test-startup-agenda-${crypto.randomUUID()}`
  rt = await createRuntime(dbName)
  rt.keyProvider.setDek(await importDek(generateDek()))
  rt.readGuard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
})

afterEach(async () => {
  rt.db.close()
  await Dexie.delete(dbName)
})

describe('seedStartupMotivesAndTariffs', () => {
  it('creates standard motives, the default tariff grid, and prices bookable motives', async () => {
    const first = await seedStartupMotivesAndTariffs(rt.db, rt.repos, ctx, appointmentTypeLabel, {
      priceMotives: true,
    })
    expect(first.motivesCreated).toBeGreaterThan(0)
    expect(first.tariffsCreated).toBeGreaterThan(0)
    expect(first.motivesPriced).toBeGreaterThan(0)
    expect((await listMotives(rt.repos)).some((m) => m.tariffId)).toBe(true)
    expect((await listTariffs(rt.db, rt.repos)).length).toBeGreaterThan(0)

    const again = await seedStartupMotivesAndTariffs(rt.db, rt.repos, ctx, appointmentTypeLabel, {
      priceMotives: true,
    })
    expect(again).toEqual({ motivesCreated: 0, tariffsCreated: 0, motivesPriced: 0 })
  })
})
