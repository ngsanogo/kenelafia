import { describe, expect, it } from 'vitest'
import { canonicalizeBirthDate, type BirthDateInput } from '../birthDate'
import type { Patient } from '../entities'
import { CODE_SYSTEM, EXTENSION, identifierSystemUri } from './namespace'
import { patientToFhir } from './patientProjection'

const project = (over: Partial<Patient> = {}) =>
  patientToFhir({
    id: 'p1',
    kind: 'Patient',
    readableId: 'R1',
    family: 'Diallo',
    given: ['Awa'],
    gender: 'female',
    birthDate: '1994-05-02',
    birthDatePrecision: 'day',
    siteId: 's1',
    version: 3,
    updatedAt: '2026-01-01T00:00:00.000Z',
    updatedAtHlc: '1:1:d',
    ...over,
  } as Patient)

describe('patientToFhir — birth date', () => {
  const bornAs = (input: BirthDateInput) =>
    project(canonicalizeBirthDate(input, new Date('2026-12-12T00:00:00Z'))).birthDate

  it('sends a known day as it is', () => {
    expect(bornAs({ precision: 'day', date: '1994-05-02' })).toBe('1994-05-02')
  })

  it('never sends a day or a month nobody gave', () => {
    expect(bornAs({ precision: 'month', year: 1994, month: 5 })).toBe('1994-05')
    expect(bornAs({ precision: 'year', year: 1990 })).toBe('1990')
    expect(bornAs({ precision: 'estimated-age', age: 28 })).toBe('1998')
  })
})

describe('patientToFhir — the rest of the identity', () => {
  it('puts the facility record number first, then each outside identifier under its own system', () => {
    const { identifier } = project({ identifiers: [{ system: 'nina', value: 'N-000' }] })
    expect(identifier).toEqual([
      { system: `${CODE_SYSTEM.local}/readable-id`, value: 'R1' },
      { system: identifierSystemUri('nina', 'any'), value: 'N-000' },
    ])
  })

  it('names a national number, and never gives two facilities the same system for it', () => {
    const national = (siteId: string) =>
      (
        project({ siteId, identifiers: [{ system: 'national', name: 'NNI', value: '77' }] })
          .identifier as { system: string }[]
      )[1]
    expect(national('site-a')).toMatchObject({ type: { text: 'NNI' }, value: '77' })
    expect(national('site-a').system).not.toBe(national('site-b').system)
  })

  it('says a death with its date when known, as a plain fact otherwise, and nothing unrecorded', () => {
    expect(project({ deceasedBoolean: true, deceasedDateTime: '2026-03-01' })).toMatchObject({
      deceasedDateTime: '2026-03-01',
    })
    expect(project({ deceasedBoolean: true }).deceasedBoolean).toBe(true)
    expect(project()).not.toHaveProperty('deceasedBoolean')
  })

  it('is no longer active once deleted or marked so', () => {
    expect(project().active).toBe(true)
    expect(project({ active: false }).active).toBe(false)
    expect(project({ deletedAt: '2026-02-01T00:00:00.000Z' }).active).toBe(false)
  })

  it('carries the clock of the record and of each field, and the tombstone', () => {
    const { extension, meta } = project({
      deletedAt: '2026-02-01T00:00:00.000Z',
      fieldMeta: { phone: { hlc: '2:1:d', deviceId: 'd' } },
    })
    expect(meta).toEqual({ versionId: '3', lastUpdated: '2026-01-01T00:00:00.000Z' })
    expect(extension).toEqual([
      { url: EXTENSION.hlc, valueString: '1:1:d' },
      { url: EXTENSION.tombstone, valueDateTime: '2026-02-01T00:00:00.000Z' },
      {
        url: EXTENSION.fieldMeta,
        extension: [
          {
            url: 'phone',
            extension: [
              { url: 'hlc', valueString: '2:1:d' },
              { url: 'deviceId', valueString: 'd' },
            ],
          },
        ],
      },
      { url: EXTENSION.siteId, valueString: 's1' },
    ])
  })
})
