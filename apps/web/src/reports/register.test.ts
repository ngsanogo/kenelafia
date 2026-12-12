import { describe, expect, it } from 'vitest'
import { buildRegister, type RegisterInput } from './register'
import type { Encounter, Patient, Pregnancy } from '@kenelafia/domain/entities'

/** Pins period filter, closed antenatal visits only, clinical columns (Hb, HIV, referral), name sort. */

function patient(id: string, family: string, given: string): Patient {
  return {
    id,
    readableId: `CSK-${id.toUpperCase()}`,
    family,
    given: [given],
    birthDate: '1996-01-01',
    birthDateEstimated: false,
    village: 'Diabaly',
  } as unknown as Patient
}

function pregnancy(patientId: string, lmp: string): Pregnancy {
  return { patientId, status: 'ongoing', lmp, gravida: 2, para: 1 } as unknown as Pregnancy
}

function encounter(
  patientId: string,
  typeText: string,
  periodStart: string,
  status = 'finished',
): Encounter {
  return { patientId, type: { text: typeText }, periodStart, status } as unknown as Encounter
}

/** A measure of Awa (`p1`), final unless said otherwise. */
const measure = (
  conceptCode: string,
  value: string | number | boolean,
  day: string,
  over: Partial<RegisterInput['observations'][number]> = {},
): RegisterInput['observations'][number] => ({
  patientId: 'p1',
  conceptCode,
  value,
  status: 'final',
  effectiveDateTime: `${day}T09:00:00.000Z`,
  ...over,
})

const base: Omit<RegisterInput, 'patients' | 'pregnancies' | 'encounters' | 'observations'> = {
  siteName: 'CSCOM de Diabaly',
  periodStart: '2026-07-01',
  periodEnd: '2026-07-31',
  at: '2026-07-15T00:00:00.000Z',
}

describe('buildRegister — periodic antenatal-care register', () => {
  it('one row per patient seen in the period, with joined encounters and clinical columns', () => {
    const data = buildRegister({
      ...base,
      patients: [patient('p1', 'Traoré', 'Awa')],
      pregnancies: [pregnancy('p1', '2026-01-01')],
      encounters: [
        encounter('p1', 'CPN1', '2026-07-05T09:00:00.000Z'),
        encounter('p1', 'CPN2', '2026-07-20T09:00:00.000Z'),
      ],
      observations: [
        measure('taux-hemoglobine', 10.5, '2026-07-05'),
        measure('serologie-vih', 'POSITIF', '2026-07-05'),
        measure('reference-evacuation', true, '2026-07-05'),
      ],
    })
    expect(data.rows).toHaveLength(1)
    const row = data.rows[0]
    expect(row.name).toBe('Traoré Awa')
    expect(row.readableId).toBe('CSK-P1')
    expect(row.visits).toBe('CPN1, CPN2')
    expect(row.hb).toBe('10,5')
    expect(row.vih).toBe('Positif') // label resolved from the value set
    expect(row.reference).toBe(true)
    expect(row.gravida).toBe(2)
    expect(row.ga?.length).toBeGreaterThan(0) // gestational age derived from the LMP
  })

  it('shows the latest measure of the pregnancy or the period, whatever order they are read in', () => {
    const row = (observations: RegisterInput['observations']) =>
      buildRegister({
        ...base,
        patients: [patient('p1', 'Traoré', 'Awa')],
        pregnancies: [{ ...pregnancy('p1', '2026-01-01'), id: 'g2' }],
        encounters: [encounter('p1', 'CPN2', '2026-07-20T09:00:00.000Z')],
        observations,
      }).rows[0]

    const measures = [
      measure('taux-hemoglobine', 11, '2026-07-20', { pregnancyId: 'g2' }),
      measure('taux-hemoglobine', 9, '2026-05-02', { pregnancyId: 'g2' }),
      measure('taux-hemoglobine', 7, '2026-08-03', { pregnancyId: 'g2' }), // after the period
      measure('taux-hemoglobine', 6, '2026-07-25', { status: 'entered-in-error' }),
    ]
    expect(row(measures).hb).toBe('11')
    expect(row([...measures].reverse()).hb).toBe('11')

    // Her result of this pregnancy stands from one month to the next; the earlier one's does not.
    const positive = measure('serologie-vih', 'POSITIF', '2023-02-01', { pregnancyId: 'g1' })
    expect(row([positive]).vih).toBeUndefined()
    const negative = measure('serologie-vih', 'NEGATIF', '2026-05-02', { pregnancyId: 'g2' })
    expect(row([negative, positive]).vih).toBe('Négatif')

    // A referral belongs to the month it was decided in, whatever the next visit answers.
    const referred = (day: string) =>
      row([
        measure('reference-evacuation', true, day, { pregnancyId: 'g2' }),
        measure('reference-evacuation', false, '2026-07-20', { pregnancyId: 'g2' }),
      ]).reference
    expect(referred('2026-07-05')).toBe(true)
    expect(referred('2026-05-02')).toBe(false)
  })

  it('describes the pregnancy the visits followed, as it was at the last of them', () => {
    const visit = (text: string, day: string): Encounter => ({
      ...encounter('p1', text, `${day}T09:00:00.000Z`),
      pregnancyId: 'g1',
    })
    const row = buildRegister({
      ...base,
      patients: [patient('p1', 'Traoré', 'Awa')],
      // Printed long after: that pregnancy ended, and another one is ongoing.
      at: '2028-02-01T00:00:00.000Z',
      pregnancies: [
        { ...pregnancy('p1', '2027-11-01'), id: 'g2', gravida: 3 },
        { ...pregnancy('p1', '2026-01-01'), id: 'g1', status: 'completed' },
      ],
      encounters: [visit('CPN3', '2026-07-23'), visit('CPN2', '2026-07-02')],
      observations: [],
    }).rows[0]
    expect(row).toMatchObject({ lmp: '1 janv. 2026', gravida: 2, visits: 'CPN2, CPN3' })
    expect(row.ga).toContain('29 SA') // 203 days after 1 January
    expect(row.age).toBe('30 ans') // born in 1996: at the visit, not in 2028
  })

  it('lists antenatal visits only — a malaria or paediatric consultation is not a CPN', () => {
    const data = buildRegister({
      ...base,
      patients: [patient('p1', 'Traoré', 'Awa'), patient('p2', 'Diallo', 'Moussa')],
      pregnancies: [pregnancy('p1', '2026-01-01')],
      encounters: [
        encounter('p1', 'CPN1', '2026-07-05T09:00:00.000Z'),
        encounter('p1', 'PALU', '2026-07-06T09:00:00.000Z'),
        encounter('p2', 'PED', '2026-07-07T09:00:00.000Z'),
      ],
      observations: [],
    })
    expect(data.rows.map((r) => r.name)).toEqual(['Traoré Awa'])
    expect(data.rows[0].visits).toBe('CPN1')
  })

  it('excludes encounters OUTSIDE the period and encounters NOT closed', () => {
    const data = buildRegister({
      ...base,
      patients: [patient('p1', 'Traoré', 'Awa'), patient('p2', 'Diallo', 'Fanta')],
      pregnancies: [],
      encounters: [
        encounter('p1', 'CPN1', '2026-06-15T09:00:00.000Z'), // outside the period (June)
        encounter('p2', 'CPN1', '2026-07-10T09:00:00.000Z', 'in-progress'), // not closed
      ],
      observations: [],
    })
    expect(data.rows).toHaveLength(0)
  })

  it('sorts the rows by name (fr)', () => {
    const data = buildRegister({
      ...base,
      patients: [patient('p1', 'Traoré', 'Awa'), patient('p2', 'Coulibaly', 'Bakary')],
      pregnancies: [],
      encounters: [
        encounter('p1', 'CPN1', '2026-07-05T09:00:00.000Z'),
        encounter('p2', 'CPN1', '2026-07-06T09:00:00.000Z'),
      ],
      observations: [],
    })
    expect(data.rows.map((r) => r.name)).toEqual(['Coulibaly Bakary', 'Traoré Awa'])
  })
})
