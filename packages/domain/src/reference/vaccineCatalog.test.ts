import { describe, expect, it } from 'vitest'
import {
  CHILD_IMMUNIZATION_SCHEDULE,
  IMMUNIZATION_SCHEDULES,
  scheduleFor,
  selectImmunizationSchedule,
  validateImmunizationSchedules,
  VACCINE_CATALOG,
  type ImmunizationSchedule,
} from './vaccineCatalog'

/**
 * EPI calendar as versioned data (territory + effective date + `inForce`). Pins structure only.
 *
 * ⛔ §7 — none of these tests says a calendar is clinically correct, and none can. They pin the
 * STRUCTURE: that a country's calendar is selectable, that a superseded edition cannot produce a due
 * date, and that a deployment with no national calendar gets the country-neutral pattern LABELLED
 * as such rather than another country's calendar wearing its name.
 */

/** A throwaway schedule, so selection can be exercised without inventing clinical content. */
function schedule(over: Partial<ImmunizationSchedule>): ImmunizationSchedule {
  return {
    code: 'PROBE',
    territory: 'ML',
    effectiveFrom: '2026-01-01',
    inForce: true,
    target: 'child',
    label: 'Probe',
    entries: [],
    ...over,
  }
}

describe('the shipped schedules', () => {
  it('carries exactly one country-neutral child calendar in force to fall back to', () => {
    const generic = IMMUNIZATION_SCHEDULES.filter(
      (s) => s.inForce && s.territory === null && s.target === 'child',
    )
    expect(generic).toHaveLength(1)
  })

  it('derives CHILD_IMMUNIZATION_SCHEDULE from the generic schedule, never beside it', () => {
    // Same array reference — re-declaring the constant would break this.
    const generic = IMMUNIZATION_SCHEDULES.find((s) => s.code === 'EPI-WHO-GENERIC-CHILD')
    expect(CHILD_IMMUNIZATION_SCHEDULE).toBe(generic?.entries)
  })

  it('every catalogue vaccine carries a CVX candidate so the warehouse has a join key', () => {
    const missing = VACCINE_CATALOG.filter((v) => !v.cvx).map((v) => v.code)
    expect(missing).toEqual([])
  })

  it('names a vaccine that exists for every line of every schedule', () => {
    const codes = new Set(VACCINE_CATALOG.map((v) => v.code))
    const unknown = IMMUNIZATION_SCHEDULES.flatMap((s) =>
      s.entries.filter((e) => !codes.has(e.vaccineCode)).map((e) => `${s.code}/${e.vaccineCode}`),
    )
    expect(unknown).toEqual([])
  })

  it('keeps the doses the calendar had before it was versioned', () => {
    // Spot-check structural length and bookend doses (not clinical correctness).
    expect(CHILD_IMMUNIZATION_SCHEDULE).toHaveLength(19)
    expect(CHILD_IMMUNIZATION_SCHEDULE[0]).toMatchObject({
      vaccineCode: 'VAC-BCG',
      doseNumber: 1,
      ageDays: 0,
    })
    expect(CHILD_IMMUNIZATION_SCHEDULE.at(-1)).toMatchObject({
      vaccineCode: 'VAC-RR',
      doseNumber: 2,
      ageDays: 450,
    })
  })
})

describe('selectImmunizationSchedule', () => {
  it('falls back to the country-neutral calendar when the country has none', () => {
    const chosen = selectImmunizationSchedule('BF')
    expect(chosen?.territory).toBeNull()
    expect(chosen?.code).toBe('EPI-WHO-GENERIC-CHILD')
  })

  it('returns the country-neutral calendar when no country is known at all', () => {
    expect(selectImmunizationSchedule(null)?.territory).toBeNull()
    expect(selectImmunizationSchedule(undefined)?.territory).toBeNull()
  })

  it('says which calendar answered, so a screen never implies a national one', () => {
    expect(selectImmunizationSchedule('BF')?.label).toMatch(/générique|non validé/i)
  })

  it('has no schedule for the maternal series, and does not substitute the child one', () => {
    // Authoring maternal doses is clinical content (§7); never substitute the child calendar.
    expect(selectImmunizationSchedule('ML', 'pregnancy')).toBeUndefined()
  })
})

describe('selectImmunizationSchedule — selection rules, on fabricated calendars', () => {
  // Fabricated calendars + real `selectImmunizationSchedule` (third arg) — shipped pack has one.
  const generic = schedule({ code: 'GEN', territory: null })

  it('prefers a national calendar over the country-neutral one', () => {
    const ml = schedule({ code: 'ML-2026', territory: 'ML' })
    expect(selectImmunizationSchedule('ML', 'child', [generic, ml])?.code).toBe('ML-2026')
  })

  it('never selects a superseded edition: a calendar out of force produces no due date', () => {
    const old = schedule({
      code: 'ML-2024',
      territory: 'ML',
      effectiveFrom: '2024-07-01',
      inForce: false,
    })
    expect(selectImmunizationSchedule('ML', 'child', [generic, old])?.code).toBe('GEN')
  })

  it('takes the most recent edition when a country carries several in force', () => {
    const y24 = schedule({ code: 'ML-2024', territory: 'ML', effectiveFrom: '2024-07-01' })
    const y26 = schedule({ code: 'ML-2026', territory: 'ML', effectiveFrom: '2026-01-01' })
    expect(selectImmunizationSchedule('ML', 'child', [generic, y24, y26])?.code).toBe('ML-2026')
  })

  it('does not cross targets: a pregnancy calendar never answers a child question', () => {
    const maternal = schedule({ code: 'ML-MAT', territory: 'ML', target: 'pregnancy' })
    expect(selectImmunizationSchedule('ML', 'child', [maternal])).toBeUndefined()
  })

  it('returns nothing at all when there is no fallback either', () => {
    expect(selectImmunizationSchedule('ML', 'child', [])).toBeUndefined()
  })
})

describe('scheduleFor', () => {
  it('returns one vaccine’s doses, ordered', () => {
    const doses = scheduleFor('VAC-PENTA')
    expect(doses.map((d) => d.doseNumber)).toEqual([1, 2, 3])
    expect(doses.map((d) => d.ageDays)).toEqual([42, 70, 98])
  })

  it('reads whichever schedule it is given, not only the generic one', () => {
    const lines = [
      { vaccineCode: 'VAC-BCG', doseNumber: 2, ageDays: 30, contactLabel: 'x' },
      { vaccineCode: 'VAC-BCG', doseNumber: 1, ageDays: 0, contactLabel: 'y' },
    ]
    expect(scheduleFor('VAC-BCG', lines).map((d) => d.doseNumber)).toEqual([1, 2])
  })

  it('returns nothing for a vaccine the schedule does not mention', () => {
    expect(scheduleFor('VAC-VAT')).toEqual([])
  })
})

describe('validateImmunizationSchedules', () => {
  // Fabricated calendars — shipped pack cannot trigger "two in force for one country".
  const known = new Set(VACCINE_CATALOG.map((v) => v.code))
  const generic = schedule({ code: 'GEN', territory: null })

  it('reports nothing on the calendars actually shipped', () => {
    expect(validateImmunizationSchedules(IMMUNIZATION_SCHEDULES, known)).toEqual([])
  })

  it('refuses a line naming a vaccine that cannot be recorded', () => {
    const bad = schedule({
      code: 'BAD',
      entries: [{ vaccineCode: 'VAC-NOPE', doseNumber: 1, ageDays: 0, contactLabel: 'x' }],
    })
    expect(validateImmunizationSchedules([generic, bad], known)).toContain(
      'Immunization schedule BAD → unknown vaccine code: VAC-NOPE',
    )
  })

  it('refuses two calendars IN FORCE for one country and target', () => {
    const a = schedule({ code: 'ML-A', territory: 'ML' })
    const b = schedule({ code: 'ML-B', territory: 'ML', effectiveFrom: '2027-01-01' })
    expect(validateImmunizationSchedules([generic, a, b], known)).toContain(
      'Two immunization schedules in force for ML#child',
    )
  })

  it('accepts a superseded edition beside the one in force', () => {
    const old = schedule({
      code: 'ML-2024',
      territory: 'ML',
      effectiveFrom: '2024-07-01',
      inForce: false,
    })
    const now = schedule({ code: 'ML-2026', territory: 'ML' })
    expect(validateImmunizationSchedules([generic, old, now], known)).toEqual([])
  })

  it('refuses a duplicated schedule code', () => {
    const twin = schedule({ code: 'GEN', territory: 'ML' })
    expect(validateImmunizationSchedules([generic, twin], known)).toContain(
      'Immunization schedule code duplicated: GEN',
    )
  })

  it('refuses a pack with no country-neutral calendar to fall back to', () => {
    const national = schedule({ code: 'ML', territory: 'ML' })
    expect(validateImmunizationSchedules([national], known)).toContain(
      'No country-neutral child immunization schedule in force to fall back to',
    )
  })
})
