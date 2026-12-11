import { describe, expect, it } from 'vitest'
import type { Encounter, Observation, ObservationValue } from '@kenelafia/domain/entities'
import { conceptToCodeable } from './registry'
import { encounterTypeConcept } from '@/repo/clinical'
import {
  buildPatientVitals,
  isBloodPressureSeries,
  isVitalSeries,
  type VitalSeries,
} from './vitalsSeries'

const meta = {
  siteId: 'site-1',
  originDeviceId: 'd1',
  version: 1,
  createdAt: '2026-06-01T10:00:00Z',
  createdBy: 'u',
  createdDevice: 'd1',
  updatedAt: '2026-06-01T10:00:00Z',
  updatedBy: 'u',
  updatedDevice: 'd1',
  updatedAtHlc: '000000001700000:00001:d1',
  deletedAt: null,
  del: 0 as const,
  schemaVersion: 1,
}

function enc(id: string, periodStart: string, over: Partial<Encounter> = {}): Encounter {
  return {
    ...meta,
    id,
    kind: 'Encounter',
    patientId: 'p1',
    // An encounter type is NOT a clinical concept: it lives in its own code system
    // (`CODE_SYSTEM.encounterType`), which is why production builds it with `encounterTypeConcept`.
    type: encounterTypeConcept('MG', 'Médecine générale'),
    status: 'finished',
    periodStart,
    ...over,
  }
}

function obs(
  id: string,
  conceptCode: string,
  value: ObservationValue,
  encounterId: string,
  over: Partial<Observation> = {},
): Observation {
  return {
    ...meta,
    id,
    kind: 'Observation',
    patientId: 'p1',
    encounterId,
    code: conceptToCodeable(conceptCode),
    conceptCode,
    valueType: 'quantity',
    value,
    status: 'final',
    effectiveDateTime: '2026-06-01',
    ...over,
  }
}

describe('buildPatientVitals — patient-level vitals curves', () => {
  const encounters = [
    enc('e1', '2026-01-10T09:00:00Z'),
    enc('e2', '2026-03-15T09:00:00Z'),
    enc('e3', '2026-06-20T09:00:00Z'),
  ]

  it('one series per concept measured ≥ 2 times, chronological, x-axis = encounter date', () => {
    const series = buildPatientVitals(encounters, [
      obs('o1', 'poids', 62, 'e1'),
      obs('o2', 'poids', 65, 'e2'),
      obs('o3', 'poids', 68, 'e3'),
    ])
    expect(series).toHaveLength(1)
    const poids = series[0]
    expect(isVitalSeries(poids)).toBe(true)
    if (!isVitalSeries(poids)) return
    expect(poids.conceptCode).toBe('poids')
    expect(poids.unit).toBe('kg')
    expect(poids.points.map((p) => p.value)).toEqual([62, 65, 68]) // sorted by encounter date
    expect(poids.points.map((p) => p.date)).toEqual(['2026-01-10', '2026-03-15', '2026-06-20'])
    // Real increasing x-axis (epoch days) → correct slope despite the uneven spacing.
    expect(poids.points[0].x).toBeLessThan(poids.points[2].x)
  })

  it('pulse and heart rate are one chart, under the heart rate, which wins at a shared visit', () => {
    const series = buildPatientVitals(encounters, [
      obs('o1', 'pouls', 72, 'e1'),
      obs('o2', 'frequence-cardiaque', 76, 'e2'),
      obs('o3', 'pouls', 90, 'e3'),
      obs('o4', 'frequence-cardiaque', 80, 'e3'),
    ])
    expect(series.map((s) => (isVitalSeries(s) ? s.conceptCode : s.kind))).toEqual([
      'frequence-cardiaque',
    ])
    const [rate] = series as VitalSeries[]
    expect(rate.points.map((p) => [p.date, p.value])).toEqual([
      ['2026-01-10', 72],
      ['2026-03-15', 76],
      ['2026-06-20', 80],
    ])
  })

  it('a single measurement → no curve (no noise)', () => {
    expect(buildPatientVitals(encounters, [obs('o1', 'taille', 165, 'e1')])).toEqual([])
  })

  it('excludes measurements from a CANCELLED encounter (never a ghost point in the trend)', () => {
    const encs = [
      enc('e1', '2026-01-10T09:00:00Z'),
      enc('e2', '2026-03-15T09:00:00Z'),
      enc('e3', '2026-06-20T09:00:00Z', { status: 'cancelled' }), // cancelled encounter (wrong patient)
    ]
    const series = buildPatientVitals(encs, [
      obs('o1', 'poids', 62, 'e1'),
      obs('o2', 'poids', 63, 'e2'),
      obs('o3', 'poids', 95, 'e3'), // aberrant weight entered, then encounter cancelled → must NOT be plotted
    ])
    const poidsRow = series.find((s): s is VitalSeries => isVitalSeries(s) && s.conceptCode === 'poids')
    expect(poidsRow?.points.map((p) => p.value)).toEqual([62, 63]) // the ghost 95 is discarded
  })

  it('includes the DERIVED BMI (unlike the flowsheet)', () => {
    const series = buildPatientVitals(encounters, [
      obs('o1', 'imc', 22.8, 'e1', { derived: true }),
      obs('o2', 'imc', 25, 'e2', { derived: true }),
    ])
    expect(series.some((s) => isVitalSeries(s) && s.conceptCode === 'imc')).toBe(true)
  })

  it('excludes entered-in-error and non-numeric values', () => {
    const series = buildPatientVitals(encounters, [
      obs('o1', 'poids', 62, 'e1'),
      obs('o2', 'poids', 63, 'e2', { status: 'entered-in-error' }),
      obs('o3', 'ta-systolique', 'non numérique', 'e1', { valueType: 'code' }),
    ])
    // poids has only one valid measurement → no curve; the text value is ignored.
    expect(series).toEqual([])
  })

  it('series order = dictionary order (universal vitals first)', () => {
    const series = buildPatientVitals(encounters, [
      obs('h1', 'taux-hemoglobine', 11, 'e1'),
      obs('h2', 'taux-hemoglobine', 10, 'e2'),
      obs('w1', 'poids', 62, 'e1'),
      obs('w2', 'poids', 65, 'e2'),
    ])
    const first = series[0]
    expect(isVitalSeries(first)).toBe(true)
    if (!isVitalSeries(first)) return
    expect(first.conceptCode).toBe('poids')
  })

  it('one value per encounter: on a duplicate within an encounter, the most recent wins', () => {
    const series = buildPatientVitals(
      [enc('e1', '2026-01-10T09:00:00Z'), enc('e2', '2026-02-10T09:00:00Z')],
      [
        obs('o1', 'poids', 60, 'e1', { effectiveDateTime: '2026-01-10T09:00:00Z' }),
        obs('o2', 'poids', 61, 'e1', { effectiveDateTime: '2026-01-10T10:00:00Z' }), // corrected later
        obs('o3', 'poids', 65, 'e2'),
      ],
    )
    const poidsOnly = series[0]
    expect(isVitalSeries(poidsOnly)).toBe(true)
    if (!isVitalSeries(poidsOnly)) return
    expect(poidsOnly.points.map((p) => p.value)).toEqual([61, 65]) // 61 wins in e1
  })

  it('merges SBP+DBP into a combined blood-pressure chart when ≥ 2 encounters align', () => {
    const series = buildPatientVitals(encounters, [
      obs('s1', 'ta-systolique', 118, 'e1'),
      obs('s2', 'ta-systolique', 122, 'e2'),
      obs('s3', 'ta-systolique', 165, 'e3'),
      obs('d1', 'ta-diastolique', 74, 'e1'),
      obs('d2', 'ta-diastolique', 78, 'e2'),
      obs('d3', 'ta-diastolique', 112, 'e3'),
    ])
    expect(series).toHaveLength(1)
    expect(isBloodPressureSeries(series[0])).toBe(true)
    if (!isBloodPressureSeries(series[0])) return
    expect(series[0].points.map((p) => [p.systolic, p.diastolic])).toEqual([
      [118, 74],
      [122, 78],
      [165, 112],
    ])
  })

  it('keeps SBP and DBP separate when fewer than 2 encounters align', () => {
    const series = buildPatientVitals(
      [enc('e1', '2026-01-10T09:00:00Z'), enc('e2', '2026-03-15T09:00:00Z')],
      [
        obs('s1', 'ta-systolique', 118, 'e1'),
        obs('s2', 'ta-systolique', 122, 'e2'),
        obs('d1', 'ta-diastolique', 74, 'e1'), // only one aligned DBP
      ],
    )
    expect(series.some((s) => isVitalSeries(s) && s.conceptCode === 'ta-systolique')).toBe(true)
    expect(series.some((s) => isVitalSeries(s) && s.conceptCode === 'ta-diastolique')).toBe(false)
  })
})
