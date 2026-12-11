import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { ForbiddenError } from '@kenelafia/api-contract'
import {
  recordImmunization,
  recordImmunizationNotGiven,
  markImmunizationEnteredInError,
  listPatientImmunizations,
  UnknownVaccineCodeError,
} from './immunizations'
import {
  childScheduleOutgrown,
  dueImmunizations,
  overdueImmunizations,
  immunizationCoverage,
} from '@kenelafia/domain/immunization'
import type { Immunization } from '@kenelafia/domain/entities'
import { validateImmunizationSchedules } from '@kenelafia/domain/reference/vaccineCatalog'

let db: KenelafiaDB
let repos: Repositories
let counter = 0
let childId: string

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
    name: 'PEV',
    codePrefix: 'PEV',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

beforeEach(async () => {
  db = openDb(`test-immunizations-${counter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite()
  const p = await repos.patients.create(
    {
      family: 'Coulibaly',
      given: ['Awa'],
      gender: 'female',
      birthDate: '2026-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  childId = p.id
})
afterEach(async () => {
  await db.delete()
})

describe('recordImmunization', () => {
  it('freezes the label and defaults the route from the catalogue', async () => {
    const dose = await recordImmunization(db, repos, { patientId: childId, vaccineCode: 'VAC-BCG' }, ctx)
    expect(dose.label).toBe('BCG')
    // BCG is intradermal whether or not anyone typed it.
    expect(dose.route).toBe('intradermal')
    expect(dose.status).toBe('completed')
  })

  it('lets an explicit route win over the catalogue default', async () => {
    const dose = await recordImmunization(
      db,
      repos,
      { patientId: childId, vaccineCode: 'VAC-BCG', route: 'sc' },
      ctx,
    )
    expect(dose.route).toBe('sc')
  })

  it('seals the vaccine code and the lot number at rest', async () => {
    const dose = await recordImmunization(
      db,
      repos,
      { patientId: childId, vaccineCode: 'VAC-PENTA', doseNumber: 1, lotNumber: 'LOT-99' },
      ctx,
    )
    const raw = await db.immunizations.get(dose.id)
    expect(raw?.enc, 'the row must carry an encrypted envelope').toBeTruthy()
    expect(raw?.vaccineCode, 'the vaccine code must NOT be in cleartext').toBeUndefined()
    expect(raw?.lotNumber, 'the lot number must NOT be in cleartext').toBeUndefined()
    expect(raw?.patientId).toBe(childId)
    expect(raw?.status).toBe('completed')
    const hydrated = await repos.immunizations.get(dose.id)
    expect(hydrated?.lotNumber).toBe('LOT-99')
  })

  it('refuses an unknown vaccine code', async () => {
    await expect(
      recordImmunization(db, repos, { patientId: childId, vaccineCode: 'VAC-INVENTE' }, ctx),
    ).rejects.toBeInstanceOf(UnknownVaccineCodeError)
    expect(await db.immunizations.count()).toBe(0)
  })

  it('refuses a caller without clinical:write', async () => {
    const cashier: WriteContext = { ...ctx, userId: 'cash-1', role: 'Cashier' }
    await expect(
      recordImmunization(db, repos, { patientId: childId, vaccineCode: 'VAC-BCG' }, cashier),
    ).rejects.toBeInstanceOf(ForbiddenError)
  })
})

describe('recordImmunizationNotGiven', () => {
  it('records the refusal WITH its reason instead of leaving a silent absence', async () => {
    const missed = await recordImmunizationNotGiven(
      db,
      repos,
      { patientId: childId, vaccineCode: 'VAC-ROTA', doseNumber: 1, reason: 'Rupture de stock' },
      ctx,
    )
    expect(missed.status).toBe('not-done')
    expect(missed.notGivenReason).toBe('Rupture de stock')
    // It belongs in the booklet: the next session needs to know why the dose is missing.
    expect((await listPatientImmunizations(db, repos, childId)).map((i) => i.id)).toEqual([missed.id])
  })
})

describe('markImmunizationEnteredInError', () => {
  it('retracts a dose without deleting it: it stays on the booklet, marked', async () => {
    const dose = await recordImmunization(
      db,
      repos,
      { patientId: childId, vaccineCode: 'VAC-BCG', lotNumber: 'LOT-C' },
      ctx,
    )
    const marked = await markImmunizationEnteredInError(db, repos, dose.id, ctx)
    expect(marked.status).toBe('entered-in-error')
    const booklet = await listPatientImmunizations(db, repos, childId)
    expect(booklet.map((i) => [i.id, i.status])).toEqual([[dose.id, 'entered-in-error']])
  })
})

describe('listPatientImmunizations', () => {
  it('returns the booklet most recent first', async () => {
    await recordImmunization(
      db,
      repos,
      { patientId: childId, vaccineCode: 'VAC-BCG', administeredAt: '2026-01-01T09:00:00.000Z' },
      ctx,
    )
    await recordImmunization(
      db,
      repos,
      {
        patientId: childId,
        vaccineCode: 'VAC-PENTA',
        doseNumber: 1,
        administeredAt: '2026-02-12T09:00:00.000Z',
      },
      ctx,
    )
    const booklet = await listPatientImmunizations(db, repos, childId)
    expect(booklet.map((i) => i.vaccineCode)).toEqual(['VAC-PENTA', 'VAC-BCG'])
  })
})

// ── Pure schedule logic ────────────────────────────────────────────────────────
// Born 2026-01-01. Birth doses are due on day 0; PENTA-1 at 6 weeks = 2026-02-12.

const BIRTH = '2026-01-01'

function dose(vaccineCode: string, doseNumber: number, status: Immunization['status']): Immunization {
  return { vaccineCode, doseNumber, status } as Immunization
}

describe('dueImmunizations', () => {
  it('computes due dates from the birth date', () => {
    const due = dueImmunizations(BIRTH, [], '2026-01-01')
    const penta1 = due.find((d) => d.vaccineCode === 'VAC-PENTA' && d.doseNumber === 1)
    expect(penta1?.dueDate).toBe('2026-02-12')
    expect(penta1?.contactLabel).toBe('6 semaines')
  })

  it('treats a dose due TODAY as due, not late', () => {
    const due = dueImmunizations(BIRTH, [], BIRTH)
    const bcg = due.find((d) => d.vaccineCode === 'VAC-BCG')
    expect(bcg?.overdue).toBe(false)
  })

  it('drops a dose once it has been given', () => {
    const before = dueImmunizations(BIRTH, [], '2026-03-01')
    const after = dueImmunizations(BIRTH, [dose('VAC-BCG', 1, 'completed')], '2026-03-01')
    expect(before.length - after.length).toBe(1)
    expect(after.some((d) => d.vaccineCode === 'VAC-BCG')).toBe(false)
  })

  it('treats a NOT-GIVEN dose as settled so it stops re-listing every day', () => {
    // A refusal or a stock-out was a decision. Re-listing it forever buries the doses that still
    // genuinely need giving — the failure mode this status exists to prevent.
    const after = dueImmunizations(BIRTH, [dose('VAC-BCG', 1, 'not-done')], '2026-03-01')
    expect(after.some((d) => d.vaccineCode === 'VAC-BCG')).toBe(false)
  })

  it('does NOT let a dose entered in error settle the schedule', () => {
    const after = dueImmunizations(BIRTH, [dose('VAC-BCG', 1, 'entered-in-error')], '2026-03-01')
    expect(after.some((d) => d.vaccineCode === 'VAC-BCG')).toBe(true)
  })

  it('lists overdue doses oldest first', () => {
    const overdue = overdueImmunizations(BIRTH, [], '2026-03-01')
    expect(overdue.length).toBeGreaterThan(0)
    expect(overdue[0].dueDate).toBe('2026-01-01')
    expect(overdue.every((d) => d.overdue)).toBe(true)
    // 15-month RR is not yet due on 2026-03-01 and must not appear as late.
    expect(overdue.some((d) => d.vaccineCode === 'VAC-RR' && d.doseNumber === 2)).toBe(false)
  })
})

describe('immunizationCoverage', () => {
  it('counts only doses whose due date has PASSED', () => {
    // A newborn is not "0% covered" — nothing is due yet. Mixing the two makes any coverage report
    // meaningless.
    const atBirth = immunizationCoverage(BIRTH, [], '2026-01-01')
    expect(atBirth.due).toBe(3) // BCG, HepB birth dose, OPV0
    expect(atBirth.settled).toBe(0)
  })

  it('returns ratio 1 when nothing is due yet, never NaN', () => {
    const beforeBirth = immunizationCoverage(BIRTH, [], '2025-12-25')
    expect(beforeBirth.due).toBe(0)
    expect(beforeBirth.ratio).toBe(1)
  })

  it('rises as doses are settled', () => {
    const given = [dose('VAC-BCG', 1, 'completed'), dose('VAC-VPO', 1, 'completed')]
    const cov = immunizationCoverage(BIRTH, given, '2026-01-01')
    expect(cov).toMatchObject({ due: 3, settled: 2 })
    expect(cov.ratio).toBeCloseTo(2 / 3)
  })
})

describe('catch-up windows — the child calendar stops where catch-up stops', () => {
  // Catch-up limits (§7): birth doses of hepatitis B and oral polio within 14 days, rotavirus
  // until 24 months (720 days), every other dose until 60 months (1800 days).
  const codes = (due: { vaccineCode: string; doseNumber: number }[]) =>
    due.map((d) => `${d.vaccineCode}#${d.doseNumber}`)

  it('a 46-year-old man is neither due nor late for any child dose', () => {
    expect(dueImmunizations('1980-06-30', [], '2026-10-14')).toEqual([])
    expect(overdueImmunizations('1980-06-30', [], '2026-10-14')).toEqual([])
    expect(immunizationCoverage('1980-06-30', [], '2026-10-14')).toEqual({
      due: 0,
      settled: 0,
      ratio: 1,
    })
    expect(childScheduleOutgrown('1980-06-30', '2026-10-14')).toBe(true)
  })

  it('a dose given in childhood still counts once the calendar is outgrown', () => {
    const cov = immunizationCoverage('1980-06-30', [dose('VAC-BCG', 1, 'completed')], '2026-10-14')
    expect(cov).toEqual({ due: 1, settled: 1, ratio: 1 })
  })

  it('birth doses of hepatitis B and oral polio close after day 14; BCG stays', () => {
    // Born 2026-01-01: day 14 is 2026-01-15 (still open), day 15 is 2026-01-16 (closed).
    const day14 = codes(dueImmunizations(BIRTH, [], '2026-01-15'))
    expect(day14).toEqual(expect.arrayContaining(['VAC-BCG#1', 'VAC-HEPB-NAISS#1', 'VAC-VPO#1']))
    const day15 = codes(dueImmunizations(BIRTH, [], '2026-01-16'))
    expect(day15).toContain('VAC-BCG#1')
    expect(day15).not.toContain('VAC-HEPB-NAISS#1')
    expect(day15).not.toContain('VAC-VPO#1')
    expect(childScheduleOutgrown(BIRTH, '2026-01-16')).toBe(false)
  })

  it('rotavirus closes at 24 months while pentavalent is still caught up', () => {
    // Born 2024-01-01: day 720 is 2025-12-21.
    expect(codes(dueImmunizations('2024-01-01', [], '2025-12-21'))).toContain('VAC-ROTA#1')
    const after = codes(dueImmunizations('2024-01-01', [], '2025-12-22'))
    expect(after).not.toContain('VAC-ROTA#1')
    expect(after).not.toContain('VAC-ROTA#2')
    expect(after).toContain('VAC-PENTA#1')
  })

  it('every remaining child dose closes after the fifth birthday (day 1800)', () => {
    // Born 2020-01-01: day 1800 is 2024-12-05.
    expect(dueImmunizations('2020-01-01', [], '2024-12-05')).toHaveLength(15)
    expect(dueImmunizations('2020-01-01', [], '2024-12-06')).toEqual([])
    expect(childScheduleOutgrown('2020-01-01', '2024-12-06')).toBe(true)
  })

  it('the pack refuses a catch-up limit that closes before the dose opens', () => {
    const problems = validateImmunizationSchedules(
      [
        {
          code: 'TEST',
          territory: null,
          effectiveFrom: '2026-01-01',
          inForce: true,
          target: 'child',
          label: 'test',
          entries: [
            {
              vaccineCode: 'VAC-RR',
              doseNumber: 1,
              ageDays: 270,
              contactLabel: '9 mois',
              maxAgeDays: 270,
            },
          ],
        },
      ],
      new Set(['VAC-RR']),
    )
    expect(problems).toEqual([
      'Immunization schedule TEST → VAC-RR dose 1: catch-up limit 270 d is not after its age 270 d',
    ])
  })
})
