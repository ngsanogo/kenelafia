import { describe, expect, it } from 'vitest'
import {
  checkPlausibility,
  hasBlockingPlausibility,
  NUMERIC_BOUNDS,
  numericBoundsForAge,
  PEDIATRIC_NUMERIC_OVERRIDES,
  plausibilitySaveDecision,
} from './plausibility'

/**
 * ⛔ THIS SUITE PROVES CONSISTENCY, NEVER CLINICAL CORRECTNESS.
 *
 * It proves the code honours the bounds that are written down. It cannot prove those bounds are
 * medically right — no test can. The values are listed for a health professional to sign off in
 * `docs/clinical-thresholds-to-validate.md`, and that stop point stays open however green this file
 * is. Freezing an unvalidated threshold makes it LOOK validated, which is why the frozen table below
 * points at that document instead of standing on its own.
 *
 * `frequence-cardiaque-foetale` is the one bound that asks for confirmation (`hard`); only
 * IMPOSSIBLE_BOUNDS (temperature 25–45) refuse a save outright.
 */

/**
 * The bounds, FROZEN. Written by hand from the table, so that changing a clinical threshold cannot
 * be a silent diff: this test goes red and the change has to be argued for — and re-validated.
 * `hard: true` means the value requires confirmation before save (not a hard refusal).
 * ⛔ §7.1 — these numbers are not clinically signed off.
 */
const EXPECTED_BOUNDS: Record<string, { min: number; max: number; hard?: true }> = {
  poids: { min: 30, max: 200 },
  taille: { min: 120, max: 210 },
  'ta-systolique': { min: 60, max: 260 },
  'ta-diastolique': { min: 30, max: 160 },
  'frequence-cardiaque-foetale': { min: 50, max: 240, hard: true },
  temperature: { min: 34, max: 43 },
  'hauteur-uterine': { min: 5, max: 50 },
  'taux-hemoglobine': { min: 2, max: 20 },
  'frequence-cardiaque': { min: 30, max: 220 },
  pouls: { min: 30, max: 200 },
  'frequence-respiratoire': { min: 8, max: 60 },
  spo2: { min: 50, max: 100 },
  'douleur-evas': { min: 0, max: 10 },
  'perimetre-cranien': { min: 25, max: 60 },
  'age-gestationnel-sa': { min: 0, max: 45 },
  'glycemie-jeun': { min: 0.3, max: 3 },
  'vision-loin': { min: 0, max: 2 },
  'vision-loin-od': { min: 0, max: 2 },
  'vision-loin-og': { min: 0, max: 2 },
  'vision-pres': { min: 0, max: 2 },
  ishihara: { min: 0, max: 24 },
}

const codes = Object.keys(EXPECTED_BOUNDS)

describe('NUMERIC_BOUNDS — frozen clinical contract', () => {
  it('covers exactly the declared measurements, no more and no fewer', () => {
    expect(Object.keys(NUMERIC_BOUNDS).sort()).toEqual(codes.slice().sort())
  })

  it.each(codes)('%s keeps its exact bounds', (code) => {
    expect(NUMERIC_BOUNDS[code].min).toBe(EXPECTED_BOUNDS[code].min)
    expect(NUMERIC_BOUNDS[code].max).toBe(EXPECTED_BOUNDS[code].max)
  })

  it('asks for confirmation on the fetal heart rate, and on nothing else', () => {
    // `hard` gates a confirmation dialog — it does not refuse the save. Refusal is IMPOSSIBLE_BOUNDS.
    // Any addition here is a clinical decision, not a technical one (§7.1).
    const hard = codes.filter((c) => NUMERIC_BOUNDS[c].hard === true)
    expect(hard).toEqual(['frequence-cardiaque-foetale'])
  })
})

describe('checkPlausibility — every bound, at its edges', () => {
  /**
   * The equivalence classes that matter for a numeric bound, derived once and applied to all 15:
   * below / at / just inside the minimum, and just inside / at / above the maximum. `outOfBounds`
   * uses `v < min` and `v > max`, so both bounds are INCLUSIVE — a value sitting exactly on the
   * limit must pass. That is the rule this table pins; an off-by-one there would either nag a
   * caregiver over a legitimate reading or wave through an impossible one.
   */
  it.each(codes)('%s: accepts its limits and refuses just outside them', (code) => {
    const { min, max } = EXPECTED_BOUNDS[code]
    const span = max - min
    const inside = min + span / 2

    expect(checkPlausibility({ [code]: min }), `${code}: min is inclusive`).toEqual([])
    expect(checkPlausibility({ [code]: max }), `${code}: max is inclusive`).toEqual([])
    expect(checkPlausibility({ [code]: inside }), `${code}: mid-range is fine`).toEqual([])

    const below = checkPlausibility({ [code]: min - 0.5 })
    expect(below, `${code}: below min must be flagged`).toHaveLength(1)
    expect(below[0].conceptCode).toBe(code)

    const above = checkPlausibility({ [code]: max + 0.5 })
    expect(above, `${code}: above max must be flagged`).toHaveLength(1)
    expect(above[0].conceptCode).toBe(code)
  })

  it.each(codes)('%s: reports the level its `hard` flag implies', (code) => {
    const expected = EXPECTED_BOUNDS[code].hard ? 'critical' : 'warning'
    const issues = checkPlausibility({ [code]: EXPECTED_BOUNDS[code].max + 1 })
    expect(issues[0].level).toBe(expected)
    expect(hasBlockingPlausibility(issues)).toBe(Boolean(EXPECTED_BOUNDS[code].hard))
  })

  it('holds the fetal heart rate of the partogram to the bound of the visit', () => {
    const { min, max } = EXPECTED_BOUNDS['frequence-cardiaque-foetale']
    for (const value of [min, max])
      expect(checkPlausibility({ 'rythme-cardiaque-foetal': value })).toEqual([])
    for (const value of [min - 1, max + 1]) {
      expect(checkPlausibility({ 'rythme-cardiaque-foetal': value })).toEqual([
        { conceptCode: 'rythme-cardiaque-foetal', level: 'critical', range: `${min}–${max}` },
      ])
    }
  })

  it('names the plausible range, so the caregiver can act on it', () => {
    const [issue] = checkPlausibility({ poids: 5 })
    expect(issue.range).toContain('30')
    expect(issue.range).toContain('200')
  })
})

describe('checkPlausibility — what must NOT raise an issue', () => {
  /**
   * A plausibility check that fires on a missing or non-numeric value would block entry on an empty
   * form. `checkPlausibility` skips anything that is not a finite number — asserted here rather than
   * assumed, because the guard is a single `typeof` line.
   */
  it.each([
    ['an empty form', {}],
    ['a text value', { poids: 'soixante' }],
    ['null', { poids: null }],
    ['undefined', { poids: undefined }],
    ['NaN', { poids: Number.NaN }],
    ['a boolean', { poids: true }],
    ['an unrelated concept', { 'concept-inconnu': 99999 }],
  ])('stays silent on %s', (_label, values) => {
    expect(checkPlausibility(values)).toEqual([])
  })

  it('an empty issue list is not blocking', () => {
    expect(hasBlockingPlausibility([])).toBe(false)
  })
})

describe('checkPlausibility — several measurements at once', () => {
  it('reports each offending value once, and leaves the valid ones alone', () => {
    const issues = checkPlausibility({
      poids: 5, // below
      taille: 165, // fine
      'ta-systolique': 400, // above
      'frequence-cardiaque-foetale': 140, // fine
    })
    expect(issues.map((i) => i.conceptCode).sort()).toEqual(['poids', 'ta-systolique'])
    expect(hasBlockingPlausibility(issues)).toBe(false) // neither of those blocks a save
  })

  it('one hard value among warnings still requires confirmation', () => {
    const issues = checkPlausibility({ poids: 5, 'frequence-cardiaque-foetale': 500 })
    expect(issues).toHaveLength(2)
    expect(hasBlockingPlausibility(issues)).toBe(true)
    expect(plausibilitySaveDecision(issues, false)).toBe('confirm')
    expect(plausibilitySaveDecision(issues, true)).toBe('ok')
  })
})

describe('impossible values are refused, abnormal values are not', () => {
  it('refuses a temperature of 60 °C and will not let a confirmation through', () => {
    const issues = checkPlausibility({ temperature: 60 })
    expect(issues).toEqual([
      expect.objectContaining({ conceptCode: 'temperature', refused: true, level: 'critical' }),
    ])
    expect(plausibilitySaveDecision(issues, false)).toBe('refused')
    expect(plausibilitySaveDecision(issues, true)).toBe('refused')
  })

  it('does not treat 39.5 °C as impossible — that reading belongs to the clinical alert', () => {
    expect(checkPlausibility({ temperature: 39.5 })).toEqual([])
    expect(plausibilitySaveDecision([], false)).toBe('ok')
  })

  it('still only warns for a temperature just outside the plausible band', () => {
    const issues = checkPlausibility({ temperature: 44 })
    expect(issues).toHaveLength(1)
    expect(issues[0].refused).toBeUndefined()
    expect(issues[0].level).toBe('warning')
    expect(plausibilitySaveDecision(issues, false)).toBe('ok')
  })
})

describe('numericBoundsForAge — pediatric overrides', () => {
  it('lowers the weight floor for children under 18', () => {
    expect(numericBoundsForAge(5).poids).toEqual(PEDIATRIC_NUMERIC_OVERRIDES.poids)
    expect(numericBoundsForAge(30).poids).toEqual(NUMERIC_BOUNDS.poids)
  })

  it('accepts a 7 kg weight for a child but not for an adult', () => {
    expect(checkPlausibility({ poids: 7 }, { ageYears: 5 })).toEqual([])
    expect(checkPlausibility({ poids: 7 }, { ageYears: 30 })).toHaveLength(1)
  })

  it('flags a sub-0.5 kg entry as a typo for a newborn', () => {
    expect(checkPlausibility({ poids: 0.2 }, { ageYears: 0 })).toHaveLength(1)
  })
})
