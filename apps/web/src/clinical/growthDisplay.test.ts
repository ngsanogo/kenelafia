import { describe, expect, it } from 'vitest'
import {
  bmiForAgeDisplay,
  headCircumferenceForAgeDisplay,
  heightForAgeDisplay,
  weightForAgeDisplay,
  weightForLengthDisplay,
} from './growthDisplay'
import type { PatientVitalChart } from './vitalsSeries'

function series(conceptCode: string, lastDate: string, lastValue: number): PatientVitalChart {
  const x = Math.round(Date.parse(lastDate) / 86_400_000)
  return {
    conceptCode,
    label: conceptCode,
    points: [
      { date: '2000-01-01', value: lastValue, x: x - 30 },
      { date: lastDate, value: lastValue, x },
    ],
  }
}

const child = { birthDate: '2025-01-01', gender: 'female' as const }

describe('growth display without a shipped reference', () => {
  it('is "none" without a series or a birth date', () => {
    expect(weightForAgeDisplay(null, child)).toEqual({ kind: 'none' })
    expect(
      weightForAgeDisplay([series('poids', '2025-07-01', 7.3)], { birthDate: null, gender: 'female' }),
    ).toEqual({
      kind: 'none',
    })
  })

  it('does not score a measured child — no reference table is shipped', () => {
    expect(weightForAgeDisplay([series('poids', '2025-07-01', 7.3)], child)).toEqual({ kind: 'none' })
    expect(heightForAgeDisplay([series('taille', '2025-07-01', 67)], child)).toEqual({ kind: 'none' })
    expect(
      weightForLengthDisplay(
        [series('poids', '2025-07-01', 7.3), series('taille', '2025-07-01', 67)],
        child,
      ),
    ).toEqual({ kind: 'none' })
    expect(bmiForAgeDisplay([series('imc', '2025-07-01', 16)], child)).toEqual({ kind: 'none' })
    expect(
      headCircumferenceForAgeDisplay([series('perimetre-cranien', '2025-07-01', 43)], child),
    ).toEqual({ kind: 'none' })
  })
})
