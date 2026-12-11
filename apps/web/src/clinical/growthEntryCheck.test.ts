import { describe, expect, it } from 'vitest'
import { growthEntryAlerts } from './growthEntryCheck'

describe('growthEntryAlerts', () => {
  const patient = { birthDate: '2025-01-01', gender: 'male' as const }
  const at = '2025-01-01T10:00:00.000Z'

  it('raises no growth alert, because no reference table is shipped', () => {
    expect(growthEntryAlerts({ poids: 3.3, taille: 50 }, patient, at)).toEqual([])
    expect(
      growthEntryAlerts({ poids: 1, taille: 30, imc: 40, 'perimetre-cranien': 20 }, patient, at),
    ).toEqual([])
  })
})
