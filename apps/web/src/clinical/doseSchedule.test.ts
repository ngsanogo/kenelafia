import { describe, expect, it } from 'vitest'
import {
  DOSE_SCHEDULES,
  doseScheduleFor,
  nextDoseDue,
  validateDoseSchedules,
  type DoseScheduleRule,
} from './doseSchedule'
import { getConcept, getValueSet } from './registry'

describe('dose schedules — derivation', () => {
  const vat = doseScheduleFor('vat-dose')!
  const tpi = doseScheduleFor('tpi-sp-dose')!

  it('VAT2 is due 4 weeks after VAT1 — the exact interval issue #270 names', () => {
    const due = nextDoseDue(vat, 'VAT1', '2026-01-01')
    expect(due).not.toBeNull()
    expect(due!.nextCode).toBe('VAT2')
    expect(due!.nextRank).toBe(2)
    expect(due!.dueDate).toBe('2026-01-29') // +28 days
    expect(due!.requiredMinReached).toBe(false) // 1 dose given, requiredMin is 2
  })

  it('VAT3 uses the WIDER 6-month interval, not a constant 4 weeks', () => {
    const due = nextDoseDue(vat, 'VAT2', '2026-01-01')
    expect(due!.nextCode).toBe('VAT3')
    expect(due!.dueDate).toBe('2026-07-02') // +26 weeks = 182 days
    expect(due!.requiredMinReached).toBe(true) // 2 doses given reaches the min of 2
  })

  it('TPI-SP 2 is due 4 weeks after TPI-SP 1', () => {
    const due = nextDoseDue(tpi, 'TPISP1', '2026-03-10')
    expect(due!.nextCode).toBe('TPISP2')
    expect(due!.dueDate).toBe('2026-04-07') // +28 days
  })

  it('the required minimum is reached only once the 3rd TPI-SP dose is given', () => {
    // requiredMinReached counts the doses ALREADY given (the anchor), not the one being suggested.
    expect(nextDoseDue(tpi, 'TPISP1', '2026-03-10')!.requiredMinReached).toBe(false) // 1 given
    expect(nextDoseDue(tpi, 'TPISP2', '2026-04-07')!.requiredMinReached).toBe(false) // 2 given
    expect(nextDoseDue(tpi, 'TPISP3', '2026-05-05')!.requiredMinReached).toBe(true) // 3 given, min is 3
  })

  it('returns null past the last dose of a series — the scheme is finished', () => {
    expect(nextDoseDue(vat, 'VAT5', '2026-01-01')).toBeNull()
    expect(nextDoseDue(tpi, 'TPISP5', '2026-01-01')).toBeNull()
  })

  it('returns null for a code the series does not contain — never fabricates a due date', () => {
    // The failure this guards: an unknown code silently treated as dose 1 would invent a next dose.
    expect(nextDoseDue(vat, 'VAT9', '2026-01-01')).toBeNull()
    expect(nextDoseDue(vat, null, '2026-01-01')).toBeNull()
  })

  it('periodic status (iron-folate) suggests the next refill after the cadence', () => {
    const iron = doseScheduleFor('supplementation-fer-folates')!
    const due = nextDoseDue(iron, null, '2026-02-01')
    expect(due!.nextCode).toBeNull() // a status has no per-dose code
    expect(due!.dueDate).toBe('2026-03-01') // +4 weeks = 28 days
    expect(due!.requiredMinReached).toBe(true) // requiredMin is 1
  })

  it('periodic status (deworming) repeats every 12 weeks', () => {
    const deworm = doseScheduleFor('deparasitage')!
    expect(nextDoseDue(deworm, null, '2026-01-01')!.dueDate).toBe('2026-03-26') // +84 days
  })

  it('doseScheduleFor returns undefined for a concept with no scheme', () => {
    expect(doseScheduleFor('moustiquaire-mild')).toBeUndefined()
  })

  it('is DATA-DRIVEN: changing the interval in the rule moves the date, with no code change', () => {
    // An interval is data, not a hard-coded constant: same code, two rules differing ONLY in
    // minWeeksSincePrevious produce two different due dates.
    const base: DoseScheduleRule = {
      conceptCode: 'x',
      frLabel: 'x',
      kind: 'coded-series',
      steps: [
        { code: 'D1', rank: 1 },
        { code: 'D2', rank: 2, minWeeksSincePrevious: 4 },
      ],
      requiredMin: 1,
      source: 'test',
    }
    const widened: DoseScheduleRule = {
      ...base,
      steps: [base.steps![0], { ...base.steps![1], minWeeksSincePrevious: 8 }],
    }
    expect(nextDoseDue(base, 'D1', '2026-01-01')!.dueDate).toBe('2026-01-29') // +4 weeks
    expect(nextDoseDue(widened, 'D1', '2026-01-01')!.dueDate).toBe('2026-02-26') // +8 weeks
  })
})

describe('dose schedules — structural validation', () => {
  /** The answer-code sets the shipped rules are checked against — same wiring as the registry. */
  const answerCodesByConcept = new Map(
    DOSE_SCHEDULES.map((r) => {
      const concept = getConcept(r.conceptCode)
      const valueSet = concept?.answerSet ? getValueSet(concept.answerSet) : undefined
      return [r.conceptCode, new Set((valueSet?.answers ?? []).map((a) => a.code))] as const
    }),
  )

  it('the shipped schedules are structurally sound against the live value sets', () => {
    expect(validateDoseSchedules(DOSE_SCHEDULES, answerCodesByConcept)).toEqual([])
  })

  it('flags a step whose code the value set does not carry (hollow guarantee)', () => {
    const broken: DoseScheduleRule = {
      conceptCode: 'vat-dose',
      frLabel: 'x',
      kind: 'coded-series',
      steps: [
        { code: 'VAT1', rank: 1 },
        { code: 'VAT9', rank: 2, minWeeksSincePrevious: 4 },
      ],
      requiredMin: 1,
      source: 'test',
    }
    const problems = validateDoseSchedules([broken], answerCodesByConcept)
    expect(problems.some((p) => p.includes('VAT9') && p.includes('not in its value set'))).toBe(true)
  })

  it('flags non-contiguous ranks', () => {
    const broken: DoseScheduleRule = {
      conceptCode: 'tpi-sp-dose',
      frLabel: 'x',
      kind: 'coded-series',
      steps: [
        { code: 'TPISP1', rank: 1 },
        { code: 'TPISP3', rank: 3, minWeeksSincePrevious: 4 },
      ],
      requiredMin: 1,
      source: 'test',
    }
    expect(
      validateDoseSchedules([broken], answerCodesByConcept).some((p) => p.includes('contiguous')),
    ).toBe(true)
  })

  it('flags a non-first dose missing its interval, and a first dose that has one', () => {
    const missingInterval: DoseScheduleRule = {
      conceptCode: 'vat-dose',
      frLabel: 'x',
      kind: 'coded-series',
      steps: [
        { code: 'VAT1', rank: 1 },
        { code: 'VAT2', rank: 2 },
      ],
      requiredMin: 1,
      source: 'test',
    }
    expect(
      validateDoseSchedules([missingInterval], answerCodesByConcept).some((p) =>
        p.includes('needs minWeeksSincePrevious'),
      ),
    ).toBe(true)

    const firstHasInterval: DoseScheduleRule = {
      conceptCode: 'vat-dose',
      frLabel: 'x',
      kind: 'coded-series',
      steps: [{ code: 'VAT1', rank: 1, minWeeksSincePrevious: 4 }],
      requiredMin: 1,
      source: 'test',
    }
    expect(
      validateDoseSchedules([firstHasInterval], answerCodesByConcept).some((p) =>
        p.includes('cannot have minWeeksSincePrevious'),
      ),
    ).toBe(true)
  })

  it('flags a periodic status with no cadence and a coded series carrying one', () => {
    const noCadence: DoseScheduleRule = {
      conceptCode: 'deparasitage',
      frLabel: 'x',
      kind: 'periodic-status',
      requiredMin: 1,
      source: 'test',
    }
    expect(
      validateDoseSchedules([noCadence], answerCodesByConcept).some((p) =>
        p.includes('needs repeatEveryWeeks'),
      ),
    ).toBe(true)

    const seriesWithCadence: DoseScheduleRule = {
      conceptCode: 'vat-dose',
      frLabel: 'x',
      kind: 'coded-series',
      steps: [{ code: 'VAT1', rank: 1 }],
      repeatEveryWeeks: 4,
      requiredMin: 1,
      source: 'test',
    }
    expect(
      validateDoseSchedules([seriesWithCadence], answerCodesByConcept).some((p) =>
        p.includes('must not set repeatEveryWeeks'),
      ),
    ).toBe(true)
  })

  it('flags a duplicated concept', () => {
    const dup = doseScheduleFor('vat-dose')!
    expect(
      validateDoseSchedules([dup, dup], answerCodesByConcept).some((p) => p.includes('duplicated')),
    ).toBe(true)
  })
})
