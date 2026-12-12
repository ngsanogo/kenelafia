import { describe, expect, it } from 'vitest'
import { parseBirthDateCell, parsePatientImportCsv, PATIENT_IMPORT_MAX_ROWS } from './patientImport'

const TODAY = new Date('2026-07-23T12:00:00Z')

function parse(text: string) {
  return parsePatientImportCsv(text, TODAY)
}

describe('parsePatientImportCsv — header handling', () => {
  it('reads the canonical English header with commas', () => {
    const r = parse('family,given,gender,birth_date\nTraoré,Awa,F,1994-05-02')
    if (!r.ok) throw new Error(`unexpected file error ${r.code}`)
    expect(r.delimiter).toBe(',')
    expect(r.rows).toHaveLength(1)
    expect(r.rows[0]).toMatchObject({
      line: 2,
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
    })
    expect(r.rows[0].birth.birthDate).toBe('1994-05-02')
    expect(r.rows[0].birth.birthDatePrecision).toBe('day')
  })

  it('reads a French Excel export: semicolons, aliased headers, DD/MM/YYYY', () => {
    const r = parse(
      'Nom;Prénoms;Sexe;Date de naissance;Téléphone;Village\nKeita;Moussa Sékou;H;03/11/1988;00 12 34 56;Sanankoroba',
    )
    if (!r.ok) throw new Error(`unexpected file error ${r.code}`)
    expect(r.delimiter).toBe(';')
    expect(r.rows[0]).toMatchObject({
      family: 'Keita',
      given: ['Moussa', 'Sékou'],
      gender: 'male',
      phone: '00123456',
      village: 'Sanankoroba',
    })
    expect(r.rows[0].birth.birthDate).toBe('1988-11-03')
  })

  it('refuses a file missing a required column, naming it', () => {
    const r = parse('family,given,birth_date\nTraoré,Awa,1994-05-02')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.code).toBe('missing-columns')
    expect(r.missing).toEqual(['gender'])
  })

  it('reports unknown columns instead of silently dropping them', () => {
    const r = parse('family,given,gender,birth_date,mutuelle\nTraoré,Awa,F,1994')
    if (!r.ok) throw new Error(`unexpected file error ${r.code}`)
    expect(r.ignoredColumns).toEqual(['mutuelle'])
  })

  it('refuses an empty file', () => {
    expect(parse('')).toMatchObject({ ok: false, code: 'empty' })
    expect(parse('\n\n')).toMatchObject({ ok: false, code: 'empty' })
  })

  it('refuses a file past the ceiling instead of truncating it', () => {
    const rows = Array.from({ length: PATIENT_IMPORT_MAX_ROWS + 1 }, (_, i) => `Name${i},Given,F,1990`)
    const r = parse(`family,given,gender,birth_date\n${rows.join('\n')}`)
    expect(r).toMatchObject({ ok: false, code: 'too-many-rows' })
  })
})

describe('parsePatientImportCsv — what a spreadsheet changes', () => {
  const HEADER = 'family;given;gender;birth_date;phone'

  it('refuses the file when its dates are written month first, rather than swap half of them', () => {
    const r = parse(`${HEADER}\nTraoré;Awa;F;5/4/1990;\nKoné;Issa;M;5/14/1990;\nDiarra;Oumou;F;1988;`)

    expect(r).toEqual({
      ok: false,
      code: 'month-first-dates',
      example: { line: 3, value: '5/14/1990' },
    })
  })

  it('refuses only the line when the other dates are written day first', () => {
    const r = parse(`${HEADER}\nTraoré;Awa;F;14/5/1990;\nKoné;Issa;M;5/14/1990;`)

    if (!r.ok) throw new Error(`unexpected file error ${r.code}`)
    expect(r.rows.map((x) => x.birth.birthDate)).toEqual(['1990-05-14'])
    expect(r.errors).toEqual([{ line: 3, code: 'bad-birth-date', detail: '5/14/1990' }])
  })

  it.each(['2,23061E+10', '2.23061e10', '2E+10'])('refuses a phone number rounded to %s', (phone) => {
    const r = parse(`${HEADER}\nTraoré;Awa;F;1990;${phone}`)

    if (!r.ok) throw new Error(`unexpected file error ${r.code}`)
    expect(r.rows).toEqual([])
    expect(r.errors).toEqual([{ line: 2, code: 'bad-phone', detail: phone }])
  })

  it('reads the tabs of "Unicode text"', () => {
    const r = parse('Nom\tPrénoms\tSexe\tDDN\nTraoré\tAwa\tF\t1990')

    if (!r.ok) throw new Error(`unexpected file error ${r.code}`)
    expect(r.delimiter).toBe('\t')
    expect(r.rows[0]).toMatchObject({ family: 'Traoré', given: ['Awa'] })
  })
})

describe('parsePatientImportCsv — cells', () => {
  it('honours quoted cells containing the delimiter and escaped quotes', () => {
    const r = parse('family,given,gender,birth_date\n"Diallo, dit ""Vieux""",Amadou,M,1970')
    if (!r.ok) throw new Error(`unexpected file error ${r.code}`)
    expect(r.rows[0].family).toBe('Diallo, dit "Vieux"')
  })

  it('maps every documented gender spelling and rejects the rest', () => {
    const r = parse(
      [
        'family,given,gender,birth_date',
        'A,A,H,1990',
        'B,B,femme,1990',
        'C,C,X,1990',
        'D,D,inconnu,1990',
        'E,E,banana,1990',
      ].join('\n'),
    )
    if (!r.ok) throw new Error(`unexpected file error ${r.code}`)
    expect(r.rows.map((x) => x.gender)).toEqual(['male', 'female', 'other', 'unknown'])
    expect(r.errors).toEqual([{ line: 6, code: 'bad-gender', detail: 'banana' }])
  })

  it('collects per-row errors without losing the valid rows around them', () => {
    const r = parse(
      [
        'family,given,gender,birth_date',
        ',Awa,F,1994', // missing family
        'Traoré,,F,1994', // missing given
        'Traoré,Awa,F,31/02/2000', // impossible calendar day
        'Traoré,Awa,F,2094-01-01', // future
        'Coulibaly,Fanta,F,12/1990', // valid month precision
      ].join('\n'),
    )
    if (!r.ok) throw new Error(`unexpected file error ${r.code}`)
    expect(r.rows).toHaveLength(1)
    expect(r.rows[0].birth).toMatchObject({ birthDate: '1990-12-01', birthDatePrecision: 'month' })
    expect(r.errors.map((e) => [e.line, e.code])).toEqual([
      [2, 'missing-family'],
      [3, 'missing-given'],
      [4, 'bad-birth-date'],
      [5, 'bad-birth-date'],
    ])
  })

  it('rejects an absurdly long field instead of storing it', () => {
    const r = parse(`family,given,gender,birth_date\n${'A'.repeat(200)},Awa,F,1990`)
    if (!r.ok) throw new Error(`unexpected file error ${r.code}`)
    expect(r.errors[0]).toMatchObject({ line: 2, code: 'field-too-long' })
  })
})

describe('parseBirthDateCell', () => {
  it.each([
    ['1994-05-02', 'day', '1994-05-02'],
    ['02/05/1994', 'day', '1994-05-02'],
    ['5/1994', 'month', '1994-05-01'],
    // Year precision canonicalizes to MID-year (domain/birthDate.ts convention).
    ['1994', 'year', '1994-07-01'],
  ])('parses %s as %s precision', (raw, precision, birthDate) => {
    const parsed = parseBirthDateCell(raw, TODAY)
    expect(parsed).not.toBeNull()
    expect(parsed).toMatchObject({ birthDatePrecision: precision, birthDate })
  })

  it.each(['', 'yesterday', '31/02/2000', '2094-01-01', '13/1994', '02-05-1994', '1802'])(
    'rejects %s',
    (raw) => {
      expect(parseBirthDateCell(raw, TODAY)).toBeNull()
    },
  )
})
