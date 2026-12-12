import { describe, expect, it } from 'vitest'
import type { Encounter, Observation, Patient, Pregnancy } from '@kenelafia/domain/entities'
import { conceptToCodeable } from '@/clinical/registry'
import { buildCarnet } from './carnet'
import { inTimeZone } from '@/test/timeZone'

const meta = {
  siteId: 's',
  originDeviceId: 'd',
  version: 1,
  createdAt: '2026-04-01',
  createdBy: 'u',
  createdDevice: 'd',
  updatedAt: '2026-04-01',
  updatedBy: 'u',
  updatedDevice: 'd',
  updatedAtHlc: '0:0:d',
  deletedAt: null,
  del: 0 as const,
  schemaVersion: 1,
}
const patient: Patient = {
  ...meta,
  id: 'p1',
  kind: 'Patient',
  readableId: 'CSK-2600001X',
  family: 'Traoré',
  given: ['Awa'],
  gender: 'female',
  birthDate: '1994-05-02',
  birthDatePrecision: 'day',
  birthDateEstimated: false,
  familyNormalized: 'traore',
  givenNormalized: 'awa',
  familyPhonetic: 'T600',
  village: 'Kati',
}
const pregnancy: Pregnancy = {
  ...meta,
  id: 'pg1',
  kind: 'Pregnancy',
  patientId: 'p1',
  status: 'ongoing',
  lmp: '2026-01-01',
  edd: '2026-10-08',
  eddMethod: 'lmp',
  gravida: 2,
  para: 1,
}
const encounter: Encounter = {
  ...meta,
  id: 'e1',
  kind: 'Encounter',
  patientId: 'p1',
  pregnancyId: 'pg1',
  type: { coding: [{ system: 's', code: 'CPN1' }], text: '1re CPN' },
  status: 'finished',
  periodStart: '2026-04-01',
  gestationalAgeDays: 90,
}
const obs: Observation = {
  ...meta,
  id: 'o1',
  kind: 'Observation',
  patientId: 'p1',
  encounterId: 'e1',
  pregnancyId: 'pg1',
  code: conceptToCodeable('poids'),
  conceptCode: 'poids',
  valueType: 'quantity',
  value: 60,
  status: 'final',
  effectiveDateTime: '2026-04-01',
}

describe('buildCarnet — assembling the ANC booklet', () => {
  inTimeZone('UTC')

  it('assembles identity, pregnancy and flowsheet from the pure functions', () => {
    const c = buildCarnet({
      siteName: 'CSCOM',
      patient,
      pregnancy,
      encounters: [encounter],
      observations: [obs],
      at: '2026-04-01T10:00:00Z',
    })
    expect(c.siteName).toBe('CSCOM')
    expect(c.identity.some((f) => f.value === 'CSK-2600001X')).toBe(true)
    expect(c.pregnancy.slice(0, 2).map((f) => f.value)).toEqual(['1 janv. 2026', '8 oct. 2026'])
    expect(c.flowsheet.columns).toHaveLength(1)
    expect(c.flowsheet.rows.some((r) => r.conceptCode === 'poids')).toBe(true)
    expect(c.generatedAt).toBe('2026-04-01')
    expect(c.patientId).toBe(patient.id)
  })
})
