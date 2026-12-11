import { describe, expect, it } from 'vitest'
import {
  vitalsSummaryToValues,
  vitalAlertLevels,
  vitalAlertsByConcept,
  bloodPressureAlertLevel,
  bloodPressureAlert,
} from './vitalAlerts'
import type { PatientVitalsSummary } from '@kenelafia/domain/vitalsSummary'

describe('vitalAlertLevels', () => {
  it('reports nothing for normal vitals', () => {
    const vitals: PatientVitalsSummary = {
      taSystolique: 120,
      taDiastolique: 75,
      temperature: 36.8,
      recordedAt: '2026-07-01T10:00:00.000Z',
    }
    expect(vitalAlertLevels(vitals).size).toBe(0)
  })

  it('flags severe hypertension in a pregnancy at the antenatal thresholds', () => {
    const vitals: PatientVitalsSummary = {
      taSystolique: 165,
      taDiastolique: 112,
      recordedAt: '2026-07-01T10:00:00.000Z',
    }
    const levels = vitalAlertLevels(vitals, { pregnant: true })
    expect(levels.get('ta-systolique')).toBe('critical')
    expect(levels.get('ta-diastolique')).toBe('critical')
    expect(bloodPressureAlertLevel(levels)).toBe('critical')
  })

  it('outside a pregnancy, a systolic of 165 is high but not yet an emergency', () => {
    const vitals: PatientVitalsSummary = {
      taSystolique: 165,
      taDiastolique: 112,
      recordedAt: '2026-07-01T10:00:00.000Z',
    }
    const levels = vitalAlertLevels(vitals, { sex: 'male', pregnant: false })
    expect(levels.get('ta-systolique')).toBe('warning')
    expect(levels.get('ta-diastolique')).toBe('critical')
    expect(bloodPressureAlertLevel(levels)).toBe('critical')
  })

  it('flags a fever as warning', () => {
    const vitals: PatientVitalsSummary = {
      temperature: 38.5,
      recordedAt: '2026-07-01T10:00:00.000Z',
    }
    expect(vitalAlertLevels(vitals).get('temperature')).toBe('warning')
  })

  it('keeps the rule message and source for the summary', () => {
    const vitals: PatientVitalsSummary = {
      temperature: 38.5,
      recordedAt: '2026-07-01T10:00:00.000Z',
    }
    const fever = vitalAlertsByConcept(vitals).get('temperature')
    expect(fever?.level).toBe('warning')
    expect(fever?.message).toMatch(/fièvre/i)
    expect(fever?.source?.length).toBeGreaterThan(0)
  })

  it('collapses blood pressure to the worse of systolic and diastolic', () => {
    const vitals: PatientVitalsSummary = {
      taSystolique: 165,
      taDiastolique: 112,
      recordedAt: '2026-07-01T10:00:00.000Z',
    }
    const byConcept = vitalAlertsByConcept(vitals, { sex: 'male', pregnant: false })
    const bp = bloodPressureAlert(byConcept)
    expect(bp?.level).toBe('critical')
    expect(bp?.conceptCode).toBe('ta-diastolique')
  })

  it('vitalsSummaryToValues maps all fields', () => {
    const v = vitalsSummaryToValues({
      poids: 70,
      imc: 24,
      taSystolique: 130,
      spo2: 98,
    })
    expect(v.poids).toBe(70)
    expect(v.imc).toBe(24)
    expect(v['ta-systolique']).toBe(130)
    expect(v.spo2).toBe(98)
  })
})
