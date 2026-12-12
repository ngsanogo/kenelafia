import { afterEach, describe, expect, it } from 'vitest'
import type { Immunization, Patient } from '@kenelafia/domain/entities'
import { buildVaccinationCarnet } from './vaccinationCarnet'
import { S } from '@/i18n'

const patient = {
  id: 'p1',
  readableId: 'CSK-0001',
  family: 'Diallo',
  given: ['Moussa'],
  birthDate: '2025-01-01',
  birthDatePrecision: 'day',
  birthDateEstimated: false,
  village: 'Banconi',
  commune: 'I',
  phone: '00700000',
} as Patient

const dose = (over: Partial<Immunization>): Immunization =>
  ({
    id: 'im1',
    kind: 'Immunization',
    patientId: 'p1',
    status: 'completed',
    administeredAt: '2025-01-02T10:00:00.000Z',
    vaccineCode: 'VAC-BCG',
    label: 'BCG',
    doseNumber: 1,
    lotNumber: 'LOT-1',
    del: 0,
    ...over,
  }) as Immunization

describe('buildVaccinationCarnet', () => {
  it('assembles identity, given doses and outstanding lines with the draft banner flag', () => {
    const data = buildVaccinationCarnet({
      siteName: 'CSCOM Test',
      patient,
      immunizations: [dose({})],
      at: '2025-03-01T12:00:00.000Z',
    })
    expect(data.title).toBe(S.immunization.carnetTitle)
    expect(data.identity.some((f) => f.value === 'Diallo')).toBe(true)
    expect(data.doses).toHaveLength(1)
    expect(data.doses[0]?.lot).toBe('LOT-1')
    expect(data.due.length).toBeGreaterThan(0)
    expect(data.due.some((d) => d.overdue)).toBe(true)
    // A booklet is read for years: every date says its own.
    expect(data.identity.find((f) => f.label === S.patient.birthDate)?.value).toMatch(/^1 janv\. 2025 /)
    expect(data.doses[0].administeredOn).toBe('2 janv. 2025')
    for (const line of data.due) expect(line.dueOn).toMatch(/ 20\d\d$/)
    expect(data.patientId).toBe(patient.id)
  })

  describe('the booklet is dated by the LOCAL day, like the screen that prints it', () => {
    // Booklet must use the local day (like the screen), not the UTC prefix of the instant.
    // TZ pinned so the premise holds on any machine.
    const originalZone = process.env.TZ

    afterEach(() => {
      if (originalZone === undefined) delete process.env.TZ
      else process.env.TZ = originalZone
    })

    it('half past midnight, east of UTC: the local day, not the UTC one', () => {
      process.env.TZ = 'Pacific/Kiritimati'
      const at = new Date(2025, 2, 2, 0, 30).toISOString()
      expect(at.slice(0, 10)).toBe('2025-03-01') // the premise: UTC is still on the previous day

      const data = buildVaccinationCarnet({ siteName: 'CSCOM', patient, immunizations: [], at })

      expect(data.generatedAt).toBe('2025-03-02')
    })

    it('late evening, west of UTC: the local day, not the UTC one', () => {
      process.env.TZ = 'Pacific/Pago_Pago'
      const at = new Date(2025, 2, 1, 23, 30).toISOString()
      expect(at.slice(0, 10)).toBe('2025-03-02') // the premise: UTC is already on the next day

      const data = buildVaccinationCarnet({ siteName: 'CSCOM', patient, immunizations: [], at })

      expect(data.generatedAt).toBe('2025-03-01')
    })
  })

  it('omits entered-in-error doses from the printed given list', () => {
    const data = buildVaccinationCarnet({
      siteName: 'CSCOM',
      patient,
      immunizations: [
        dose({ id: 'ok', status: 'completed' }),
        dose({ id: 'err', status: 'entered-in-error', lotNumber: 'BAD' }),
      ],
      at: '2025-01-02T12:00:00.000Z',
    })
    expect(data.doses.map((d) => d.lot)).toEqual(['LOT-1'])
  })
})
