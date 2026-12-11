import { describe, expect, it } from 'vitest'
import {
  applicableThresholds,
  criteriaProblems,
  CRITERIA_IDENTIFIERS,
  thresholdApplies,
} from './thresholdScope'
import type { ThresholdDef } from './types'

/** `criteria` mechanism tests — fixtures are not the signed pack (§7). */

function hb(criteria: string, low: number): ThresholdDef {
  return {
    conceptCode: 'taux-hemoglobine',
    level: 'warning',
    class: 'normal',
    rule: `Hb < ${low} g/dL`,
    source: 'test',
    predicate: { op: '<', value: low },
    criteria,
  }
}

/** Fixture Hb thresholds — not signed content. */
const PREGNANT_HB = hb('$pregnant === true', 11)
const NON_PREGNANT_WOMAN_HB = hb("$pregnant !== true && $sex === 'female'", 12)
const CHILD_HB: ThresholdDef = {
  ...hb('$age < 5', 11.5),
  ageMinYears: 0,
  ageMaxYears: 4,
}

describe('thresholdApplies — one concept, several contextual ranges', () => {
  it('pregnancy selects the pregnancy range and drops the non-pregnant one', () => {
    const applicable = applicableThresholds([PREGNANT_HB, NON_PREGNANT_WOMAN_HB], {
      ageYears: 28,
      sex: 'female',
      pregnant: true,
    })
    expect(applicable.map((t) => t.predicate?.value)).toEqual([11])
  })

  it('the same woman, not pregnant, selects the other range', () => {
    const applicable = applicableThresholds([PREGNANT_HB, NON_PREGNANT_WOMAN_HB], {
      ageYears: 28,
      sex: 'female',
      pregnant: false,
    })
    expect(applicable.map((t) => t.predicate?.value)).toEqual([12])
  })

  it('sex discriminates: a male patient matches neither female-guarded range', () => {
    const applicable = applicableThresholds([PREGNANT_HB, NON_PREGNANT_WOMAN_HB], {
      ageYears: 28,
      sex: 'male',
      pregnant: false,
    })
    expect(applicable).toEqual([])
  })

  it('adult vs paediatric: the child range applies to a 3-year-old, the adult ones do not', () => {
    const table = [PREGNANT_HB, NON_PREGNANT_WOMAN_HB, CHILD_HB]
    expect(applicableThresholds(table, { ageYears: 3, sex: 'female' })).toEqual([CHILD_HB])
    expect(applicableThresholds(table, { ageYears: 28, sex: 'female', pregnant: true })).toEqual([
      PREGNANT_HB,
    ])
  })

  it('gestational age is readable, so a trimester-scoped bound is expressible', () => {
    const thirdTrimester: ThresholdDef = {
      ...hb('$gestationalWeeks >= 28', 10.5),
      criteria: '$gestationalWeeks >= 28',
    }
    expect(thresholdApplies(thirdTrimester, { ageYears: 30, gestationalWeeks: 32 })).toBe(true)
    expect(thresholdApplies(thirdTrimester, { ageYears: 30, gestationalWeeks: 12 })).toBe(false)
  })

  it('curated functions stay available inside a criteria', () => {
    const t = { ...hb('$fn.max($age, 0) >= 18', 12), criteria: '$fn.max($age, 0) >= 18' }
    expect(thresholdApplies(t, { ageYears: 40 })).toBe(true)
  })

  it('an ABSENT criteria applies unconditionally (no behaviour change for the signed pack)', () => {
    const plain: ThresholdDef = {
      conceptCode: 'ta-systolique',
      level: 'warning',
      class: 'normal',
      rule: 'PAS ≥ 140',
      source: 'test',
      predicate: { op: '>=', value: 140 },
    }
    expect(thresholdApplies(plain, {})).toBe(true)
  })
})

describe('thresholdApplies — unknown context keeps the alert', () => {
  it('an unknown pregnancy does NOT silence a pregnancy-guarded bound written loosely', () => {
    expect(thresholdApplies({ ...hb('$pregnant', 11) }, { ageYears: 28 })).toBe(true)
    expect(thresholdApplies({ ...hb('$pregnant', 11) }, { ageYears: 28, pregnant: false })).toBe(false)
  })

  it('the strict form is available to an author who wants it', () => {
    expect(thresholdApplies(PREGNANT_HB, { ageYears: 28 })).toBe(false)
  })

  it('an unevaluable criteria keeps the bound rather than silently dropping the alert', () => {
    const broken: ThresholdDef = { ...hb('$unknownName === 1', 11), criteria: '$unknownName === 1' }
    expect(thresholdApplies(broken, { ageYears: 28 })).toBe(true)
  })
})

describe('criteriaProblems — the pack refuses what it cannot evaluate', () => {
  it('accepts every whitelisted identifier', () => {
    for (const name of CRITERIA_IDENTIFIERS) {
      const expr = name === '$fn' ? '$fn.abs($age) > 0' : `${name} != null`
      expect(criteriaProblems({ ...hb(expr, 11), criteria: expr })).toEqual([])
    }
  })

  it('refuses an off-whitelist identifier — the `$sexe` typo does not silently match nobody', () => {
    const problems = criteriaProblems({ ...hb("$sexe === 'F'", 11), criteria: "$sexe === 'F'" })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('$sexe')
  })

  it('sees an identifier the interpreter would never reach (short-circuited branch)', () => {
    const expr = 'false && $tpyo'
    expect(criteriaProblems({ ...hb(expr, 11), criteria: expr })[0]).toContain('$tpyo')
  })

  it('refuses syntax the parser rejects', () => {
    const expr = '$age >='
    expect(criteriaProblems({ ...hb(expr, 11), criteria: expr })[0]).toContain('unreadable')
  })

  it('the whitelist is an argument, so the guard can be shown to bite', () => {
    const expr = '$age > 18'
    expect(criteriaProblems({ ...hb(expr, 11), criteria: expr }, ['$sex'])[0]).toContain('$age')
  })
})

describe('applicableThresholds — input bounds never reach the alert engine', () => {
  it('drops `absolute` bounds, which gate typing and raise no clinical alert', () => {
    const absolute: ThresholdDef = {
      conceptCode: 'poids',
      level: 'warning',
      class: 'absolute',
      rule: 'Valeur hors 30–200 kg improbable',
      source: 'test',
    }
    expect(applicableThresholds([absolute, PREGNANT_HB], { ageYears: 28, pregnant: true })).toEqual([
      PREGNANT_HB,
    ])
  })
})
