import { describe, expect, it, vi } from 'vitest'
import { referenceBandFor } from './referenceBands'
import { thresholdsFor } from './registry'
import type { ThresholdDef } from './types'

// Hand-built threshold tables below use mockReturnValueOnce so mocks do not leak between tests.
vi.mock('./registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./registry')>()
  return { ...actual, thresholdsFor: vi.fn(actual.thresholdsFor) }
})

describe('referenceBandFor — indicative bands from the signed content', () => {
  it('systolic BP: normal zone below 140 mmHg (lowest warning threshold)', () => {
    expect(referenceBandFor('ta-systolique')).toEqual({ high: 140 })
  })

  it('diastolic BP: normal zone below 90 mmHg', () => {
    expect(referenceBandFor('ta-diastolique')).toEqual({ high: 90 })
  })

  it('Hb: normal zone ≥ 11 g/dL in a pregnancy (pregnancy anaemia threshold)', () => {
    expect(referenceBandFor('taux-hemoglobine', { pregnant: true })).toEqual({ low: 11 })
  })

  it('Hb outside a pregnancy: only the severe-anaemia floor is signed', () => {
    expect(referenceBandFor('taux-hemoglobine', { pregnant: false })).toEqual({ low: 7 })
  })

  it('fetal heart rate: two-sided band 110–160 /min', () => {
    expect(referenceBandFor('frequence-cardiaque-foetale')).toEqual({ low: 110, high: 160 })
  })

  it('fever: normal zone below 38 °C', () => {
    expect(referenceBandFor('temperature')).toEqual({ high: 38 })
  })

  it('a concept with no numeric clinical threshold → no band', () => {
    expect(referenceBandFor('poids')).toBeUndefined()
  })

  it('paediatric patient: no adult/pregnancy band (thresholds default to ≥ 18 years)', () => {
    expect(referenceBandFor('ta-systolique', { ageYears: 8 })).toBeUndefined()
    expect(referenceBandFor('ta-systolique', { ageYears: 30 })).toEqual({ high: 140 })
  })
})

/**
 * Pins `normal` class as the reference edge; `critical` fills a side only when no `normal` bound exists
 * (hand-built table — on the signed pack both agree).
 */
describe('bandFromThresholds — the class decides which bound is the reference edge', () => {
  const table: ThresholdDef[] = [
    {
      conceptCode: 'test-analyte',
      level: 'warning',
      class: 'normal',
      rule: 'upper reference edge',
      source: 'test',
      predicate: { op: '>', value: 100 },
    },
    {
      conceptCode: 'test-analyte',
      level: 'critical',
      class: 'critical',
      rule: 'emergency ceiling',
      source: 'test',
      predicate: { op: '>', value: 90 },
    },
  ]

  it('takes the `normal` ceiling even when a `critical` one is LOWER', () => {
    vi.mocked(thresholdsFor).mockReturnValueOnce(table)
    expect(referenceBandFor('test-analyte')).toEqual({ high: 100 })
  })

  it('falls back to `critical` on a side with no `normal` bound', () => {
    vi.mocked(thresholdsFor).mockReturnValueOnce([
      ...table,
      {
        conceptCode: 'test-analyte',
        level: 'critical',
        class: 'critical',
        rule: 'emergency floor',
        source: 'test',
        predicate: { op: '<', value: 20 },
      },
    ])
    expect(referenceBandFor('test-analyte')).toEqual({ low: 20, high: 100 })
  })
})
