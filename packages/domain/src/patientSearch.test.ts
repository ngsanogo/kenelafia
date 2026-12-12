import { describe, expect, it } from 'vitest'
import { nationalPhone, normalizeName } from '@kenelafia/core/phonetics'
import { answersQuery, nearnessTo, readPatientQuery, type SearchableRecord } from './patientSearch'

function record(family: string, given: string, over: Partial<SearchableRecord> = {}): SearchableRecord {
  return {
    readableId: 'CSK-00042-K',
    family,
    given: given.split(' '),
    familyNormalized: normalizeName(family),
    givenNormalized: normalizeName(given),
    birthDate: '1990-05-02',
    birthDatePrecision: 'day',
    birthYear: 1990,
    phoneDigits: nationalPhone('+223 06 21 43 08'),
    ...over,
  }
}

const answers = (typed: string, r: SearchableRecord): boolean => {
  const query = readPatientQuery(typed)
  return query !== null && answersQuery(r, query)
}
const nearness = (typed: string, r: SearchableRecord) => nearnessTo(readPatientQuery(typed)!)(r)

describe('a record answers when it has every word typed', () => {
  const awa = record('Traoré', 'Awa')

  it.each([
    'Awa Traoré',
    'traore awa',
    'TRAORÉ',
    'tra aw',
    'Awa Traoré 1990',
    'Traoré 02/05/1990',
    'Traoré 1990-05-02',
    'Awa 06 21 43 08',
    '+223 06 21 43 08',
    '06-21-43-08',
    '214308',
    'CSK-00042',
    'Awa CSK-00042',
  ])('%s finds Awa Traoré', (typed) => {
    expect(answers(typed, awa)).toBe(true)
  })

  it.each([
    'Aminata Traoré',
    'Awa Koné',
    'Awa Traoré 1991',
    'Traoré 03/05/1990',
    'Awa 06 99 99 99',
    'raoré',
    'Awa CSK-00043',
  ])('%s does not', (typed) => {
    expect(answers(typed, awa)).toBe(false)
  })

  it('finds a person by their second surname or second given name', () => {
    const compound = record('Ba Diallo', 'Awa Fatoumata')

    expect(answers('Diallo', compound)).toBe(true)
    expect(answers('Fatoumata Diallo', compound)).toBe(true)
  })

  it('reads an apostrophe, a hyphen or a space in a name as nothing', () => {
    const fatou = record("N'Diaye", 'Fatou')

    for (const typed of ['Ndiaye', "N'Diaye", 'n diaye', 'N’Diaye Fatou']) {
      expect(answers(typed, fatou), typed).toBe(true)
    }
    expect(answers('Elhadj', record('Cissé', 'El Hadj'))).toBe(true)
  })

  it.each([
    ['Inconnu2', record('Inconnu2', 'Homme')],
    ['inconnu2 homme', record('Inconnu2', 'Homme')],
    ['Traoré jumeau 2', record('Traoré', 'Jumeau 2')],
    ['bebe2 traore', record('Traoré', 'Bébé2')],
  ])('%s finds the person registered under a name that holds a number', (typed, numbered) => {
    expect(answers(typed, numbered)).toBe(true)
  })

  it('tells two names apart by their number', () => {
    expect(answers('Traoré jumeau 2', record('Traoré', 'Jumeau 1'))).toBe(false)
    expect(answers('Inconnu2', record('Inconnu3', 'Homme'))).toBe(false)
  })

  it('does not take a record number for a name', () => {
    expect(answers('BA-00012', record('Ba', 'Awa'))).toBe(false)
  })

  it('a birth date known by its year is found by the year, never by the day it is stored as', () => {
    const yearOnly = record('Koné', 'Bakary', { birthDate: '1990-07-01', birthDatePrecision: 'year' })

    expect(answers('Koné 1990', yearOnly)).toBe(true)
    expect(answers('Koné 01/07/1990', yearOnly)).toBe(false)
  })

  it('takes an issued identifier whole, never by its beginning', () => {
    const insured = record('Koné', 'Bakary', {
      identifiers: [{ system: 'insurance', value: 'AMO-77/2026' }],
    })

    expect(answers('amo 77 2026', insured)).toBe(true)
    expect(answers('AMO-77', insured)).toBe(false)
  })

  it.each(['', '   ', '--', '’'])('"%s" asks for nothing', (typed) => {
    expect(answers(typed, awa)).toBe(false)
  })
})

describe('nearness, when nobody has every word', () => {
  it('counts the words found, in another spelling included', () => {
    const awa = record('Coulibaly', 'Awa')

    expect(nearness('Awa Koulibaly', awa)).toEqual({ found: 2, asTyped: 1 })
    expect(nearness('Awa Coulibaly 1991', awa)).toEqual({ found: 2, asTyped: 2 })
    expect(nearness('Moussa Dembélé', awa)).toEqual({ found: 0, asTyped: 0 })
  })

  it('does not take one common name for another', () => {
    expect(nearness('Diarra', record('Diallo', 'Moussa')).found).toBe(0)
    expect(nearness('Aminata', record('Koné', 'Awa')).found).toBe(0)
  })
})
