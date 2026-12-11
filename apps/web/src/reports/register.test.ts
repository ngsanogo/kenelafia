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
        { patientId: 'p1', conceptCode: 'taux-hemoglobine', value: 10.5 },
        { patientId: 'p1', conceptCode: 'serologie-vih', value: 'POSITIF' },
        { patientId: 'p1', conceptCode: 'reference-evacuation', value: true },
      ],
    })
    expect(data.rows).toHaveLength(1)
    const row = data.rows[0]
    expect(row.name).toBe('Traoré Awa')
    expect(row.readableId).toBe('CSK-P1')
    expect(row.visits).toBe('CPN1, CPN2')
    expect(row.hb).toBe('10.5')
    expect(row.vih).toBe('Positif') // label resolved from the value set
    expect(row.reference).toBe(true)
    expect(row.gravida).toBe(2)
    expect(row.ga?.length).toBeGreaterThan(0) // gestational age derived from the LMP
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
