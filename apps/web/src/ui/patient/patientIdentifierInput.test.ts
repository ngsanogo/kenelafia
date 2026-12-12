import { describe, expect, it } from 'vitest'
import { identifierChoices, identifierLabel, validateIdentifiers } from './patientIdentifierInput'
import { S } from '@/i18n'
import type { PatientIdentifier } from '@/core/identifier'

/** FABRICATED digits, real NINA shape (14 + check letter). */
const NINA = '12345678901234N'

function row(system: PatientIdentifier['system'], value: string): PatientIdentifier {
  return { system, value }
}

describe('identifierChoices — the kinds a row offers', () => {
  const labels = (over?: PatientIdentifier, name?: string) =>
    identifierChoices(over, name).map(identifierLabel)

  it('offers the NINA until the facility names the number of its country', () => {
    expect(labels()[0]).toBe('NINA')
    expect(labels(undefined, '')[0]).toBe('NINA')
    expect(labels(undefined, 'NNI')[0]).toBe('NNI')
    expect(labels(undefined, 'NNI')).not.toContain('NINA')
    expect(labels(undefined, 'NNI')).toHaveLength(labels().length)
  })

  it('keeps in its list what a row already holds, under the name it was written with', () => {
    expect(labels(row('nina', NINA), 'NNI').slice(0, 2)).toEqual(['NNI', 'NINA'])
    const named = { ...row('national', '77'), name: 'NNI' }
    expect(labels(named, 'CMU')[0]).toBe('NNI')
    expect(labels(named)[0]).toBe('NNI')
    expect(labels(row('national', '77'))[0]).toBe(S.patient.identifierNational)
  })
})

describe('validateIdentifiers — the form gate', () => {
  it('accepts a well-formed list', () => {
    const rows = [row('nina', NINA), row('insurance', 'AMO-77')]
    expect(validateIdentifiers(rows)).toEqual({ ok: true, value: rows })
  })

  it('keeps the name written with a national number, whose shape is not checked', () => {
    const rows = [{ ...row('national', '1840 0751'), name: 'NNI' }]
    expect(validateIdentifiers(rows)).toEqual({ ok: true, value: rows })
  })

  it('an empty list is valid and stores nothing', () => {
    expect(validateIdentifiers([])).toEqual({ ok: true, value: [] })
  })

  /** An accidental "+" must not block the save of a whole patient record. */
  it('drops a row nobody typed in, without complaining', () => {
    expect(validateIdentifiers([row('nina', NINA), row('cni', '   ')])).toEqual({
      ok: true,
      value: [row('nina', NINA)],
    })
  })

  /** Malformed NINA must name the expected shape, not a generic "invalid". */
  it('refuses a malformed NINA and names the shape', () => {
    expect(validateIdentifiers([row('nina', '1234')])).toEqual({
      ok: false,
      error: S.validation.identifierNinaShape,
    })
    expect(S.validation.identifierNinaShape).toMatch(/14/)
  })

  it('refuses a value that carries no identity at all', () => {
    expect(validateIdentifiers([row('record', '--')])).toEqual({
      ok: false,
      error: S.validation.identifierBlank,
    })
  })

  it('refuses a value longer than the bound', () => {
    expect(validateIdentifiers([row('record', 'A'.repeat(65))])).toEqual({
      ok: false,
      error: S.validation.identifierTooLong,
    })
  })

  it('reports the FIRST offending row, leaving later ones unreported', () => {
    const r = validateIdentifiers([row('nina', '1234'), row('record', 'A'.repeat(65))])
    expect(r).toEqual({ ok: false, error: S.validation.identifierNinaShape })
  })

  /** A slip, not a decision to arbitrate. */
  it('collapses the same number entered twice, keeping the first spelling', () => {
    const r = validateIdentifiers([row('insurance', 'AMO-77'), row('insurance', 'amo 77')])
    expect(r).toEqual({ ok: true, value: [row('insurance', 'AMO-77')] })
  })

  it('keeps the same number under two different systems', () => {
    const rows = [row('nina', NINA), row('cni', NINA)]
    expect(validateIdentifiers(rows)).toEqual({ ok: true, value: rows })
  })

  it('stores the operator’s spelling, only trimmed', () => {
    const r = validateIdentifiers([row('insurance', '  AMO-77  ')])
    expect(r).toEqual({ ok: true, value: [row('insurance', 'AMO-77')] })
  })
})
