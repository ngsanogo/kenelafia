import { describe, expect, it } from 'vitest'
import { thresholdProblems, type AbsoluteBound } from './thresholdIntegrity'
import { THRESHOLDS } from './cpnContent'
import { NUMERIC_BOUNDS } from './plausibility'
import type { ThresholdDef } from './types'

type NumericOp = '>=' | '>' | '<' | '<='

function bound(
  conceptCode: string,
  cls: ThresholdDef['class'],
  op: NumericOp,
  value: number,
): ThresholdDef {
  return {
    conceptCode,
    level: cls === 'critical' ? 'critical' : 'warning',
    class: cls,
    rule: `${conceptCode} ${op} ${value}`,
    source: 'test',
    predicate: { op, value },
  }
}

describe('thresholdProblems — the signed pack', () => {
  it('is structurally consistent', () => {
    expect(thresholdProblems(THRESHOLDS, NUMERIC_BOUNDS)).toEqual([])
  })
})

describe('thresholdProblems — severity ladder', () => {
  it('accepts a normal ceiling BELOW the critical one (the ordinary shape)', () => {
    expect(
      thresholdProblems(
        [bound('ta-systolique', 'normal', '>=', 140), bound('ta-systolique', 'critical', '>=', 160)],
        {},
      ),
    ).toEqual([])
  })

  it('refuses a normal ceiling ABOVE the critical one — the warning could never show', () => {
    const problems = thresholdProblems(
      [bound('ta-systolique', 'normal', '>=', 170), bound('ta-systolique', 'critical', '>=', 160)],
      {},
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('normal high bound 170')
  })

  it('refuses the mirrored inversion on the low side', () => {
    const problems = thresholdProblems(
      [bound('taux-hemoglobine', 'normal', '<', 6), bound('taux-hemoglobine', 'critical', '<', 7)],
      {},
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('normal low bound 6')
  })

  it('accepts the real Hb pair (normal floor 11 above the critical floor 7)', () => {
    expect(
      thresholdProblems(
        [bound('taux-hemoglobine', 'normal', '<', 11), bound('taux-hemoglobine', 'critical', '<', 7)],
        {},
      ),
    ).toEqual([])
  })

  it('says nothing when only one class is present — an incomplete ladder is not an inverted one', () => {
    expect(thresholdProblems([bound('temperature', 'normal', '>=', 38)], {})).toEqual([])
  })
})

describe('thresholdProblems — reachability under a blocking input range', () => {
  const hardFcf: Record<string, AbsoluteBound> = {
    'frequence-cardiaque-foetale': { min: 50, max: 240, hard: true },
  }

  it('accepts clinical bounds inside the blocking range', () => {
    expect(
      thresholdProblems(
        [
          bound('frequence-cardiaque-foetale', 'critical', '<', 110),
          bound('frequence-cardiaque-foetale', 'normal', '>', 160),
        ],
        hardFcf,
      ),
    ).toEqual([])
  })

  it('refuses a bound the input guard makes unreachable', () => {
    const problems = thresholdProblems(
      [bound('frequence-cardiaque-foetale', 'critical', '>=', 300)],
      hardFcf,
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('unreachable')
  })

  it('refuses an unreachable LOW bound too', () => {
    expect(
      thresholdProblems([bound('frequence-cardiaque-foetale', 'critical', '<', 30)], hardFcf),
    ).toHaveLength(1)
  })

  it('ignores a SOFT bound: the value is merely questioned, it still lands', () => {
    expect(
      thresholdProblems([bound('poids', 'critical', '>=', 300)], { poids: { min: 30, max: 200 } }),
    ).toEqual([])
  })

  it('never faults an `absolute` threshold against its own input range', () => {
    const absolute: ThresholdDef = {
      conceptCode: 'frequence-cardiaque-foetale',
      level: 'critical',
      class: 'absolute',
      rule: 'Valeur hors 50–240 /min rejetée',
      source: 'test',
      predicate: { op: '>', value: 240 },
    }
    expect(thresholdProblems([absolute], hardFcf)).toEqual([])
  })
})

describe('thresholdProblems — criteria', () => {
  it('reports an off-whitelist identifier through the same entry point', () => {
    const t: ThresholdDef = { ...bound('poids', 'normal', '>=', 100), criteria: '$weight > 1' }
    expect(thresholdProblems([t], {})[0]).toContain('$weight')
  })
})

describe('thresholdProblems — an announced absolute range is the enforced input bound', () => {
  function absolute(conceptCode: string, rule: string, level: ThresholdDef['level']): ThresholdDef {
    return { conceptCode, level, class: 'absolute', rule, source: 'test' }
  }

  it('accepts a row whose announced range and level match the input bound', () => {
    expect(
      thresholdProblems([absolute('pouls', 'Valeur hors 30–200 /min improbable', 'warning')], {
        pouls: { min: 30, max: 200 },
      }),
    ).toEqual([])
  })

  it('refuses an announced range that no input bound enforces', () => {
    const problems = thresholdProblems(
      [absolute('pouls', 'Valeur hors 30–200 /min improbable', 'warning')],
      {},
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('no input bound enforces it')
  })

  it('refuses an announced range that differs from the enforced one', () => {
    const problems = thresholdProblems(
      [absolute('hauteur-uterine', 'Valeur hors 5–50 cm improbable', 'warning')],
      { 'hauteur-uterine': { min: 5, max: 45 } },
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('input bound is 5–45')
  })

  it('refuses a critical absolute row over a soft bound, and a warning row over a hard one', () => {
    expect(
      thresholdProblems([absolute('fcf', 'Valeur hors 50–240 /min', 'critical')], {
        fcf: { min: 50, max: 240 },
      }),
    ).toHaveLength(1)
    expect(
      thresholdProblems([absolute('fcf', 'Valeur hors 50–240 /min', 'warning')], {
        fcf: { min: 50, max: 240, hard: true },
      }),
    ).toHaveLength(1)
  })

  it('ignores an absolute row that announces no range', () => {
    expect(
      thresholdProblems([absolute('ddr', 'DDR ne peut pas être dans le futur', 'critical')], {}),
    ).toEqual([])
  })
})
