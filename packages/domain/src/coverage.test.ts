import { describe, expect, it } from 'vitest'
import {
  coverageForSave as coverageForSaveIn,
  coverageInputFromPatient as coverageInputFromPatientIn,
  isInsuranceCoverage,
  normalizeCoverage as normalizeCoverageIn,
  type CoverageInput,
} from './coverage'
import type { PatientCoverage } from './entities'

/**
 * Structured coverage — SSOT for NORMALISATION: trimming, rate bounds (0–100), dropping
 * the insurer fields for a non-insurer type (guards against leftover state), and the "empty" case
 * (self-pay with no detail → no coverage). Labels are pinned web-side in
 * apps/web/src/ui/patient/coverageLabels.test.ts.
 */

// A facility in francs, unless the test says otherwise.
const normalizeCoverage = (input: CoverageInput) => normalizeCoverageIn(input, 'XOF')
const coverageInputFromPatient = (c?: PatientCoverage) => coverageInputFromPatientIn(c, 'XOF')
const coverageForSave = (input: CoverageInput, previous: PatientCoverage | undefined) =>
  coverageForSaveIn(input, previous, 'XOF')

describe('isInsuranceCoverage', () => {
  it('true for the types that carry an insurer, false otherwise', () => {
    expect(['amo', 'mutual', 'other'].every(isInsuranceCoverage as (t: string) => boolean)).toBe(true)
    expect(['self-pay', 'program', 'indigent'].some(isInsuranceCoverage as (t: string) => boolean)).toBe(
      false,
    )
  })
})

describe('normalizeCoverage', () => {
  it('self-pay with no detail → undefined (no coverage worth storing)', () => {
    expect(normalizeCoverage({ type: 'self-pay' })).toBeUndefined()
    expect(normalizeCoverage({ type: 'self-pay', payer: '  ', notes: '' })).toBeUndefined()
  })

  it('AMO: trims the strings, parses the rate and the ceiling', () => {
    const c = normalizeCoverage({
      type: 'amo',
      payer: '  CANAM  ',
      memberId: ' AMO-1 ',
      ratePercent: '70',
      ceiling: '150000',
      directBilling: true,
      verified: true,
    })
    expect(c).toEqual({
      type: 'amo',
      payer: 'CANAM',
      memberId: 'AMO-1',
      ratePercent: 70,
      ceilingXof: 150000,
      directBilling: true,
      verified: true,
    })
  })

  it('rate: the 0 and 100 bounds are ACCEPTED (no cover at all, or full cover)', () => {
    expect(normalizeCoverage({ type: 'amo', ratePercent: '0' })).toEqual({ type: 'amo', ratePercent: 0 })
    expect(normalizeCoverage({ type: 'amo', ratePercent: '100' })).toEqual({
      type: 'amo',
      ratePercent: 100,
    })
  })

  it('rate out of bounds (0–100) or non-numeric → ignored (never a nonsensical value)', () => {
    expect(normalizeCoverage({ type: 'amo', ratePercent: '150' })).toEqual({ type: 'amo' })
    expect(normalizeCoverage({ type: 'amo', ratePercent: '-5' })).toEqual({ type: 'amo' })
    expect(normalizeCoverage({ type: 'amo', ratePercent: 'abc' })).toEqual({ type: 'amo' })
  })

  it('FCFA ceiling: negative or non-numeric → ignored', () => {
    expect(normalizeCoverage({ type: 'amo', ceiling: '-1' })).toEqual({ type: 'amo' })
    expect(normalizeCoverage({ type: 'amo', ceiling: 'abc' })).toEqual({ type: 'amo' })
    expect(normalizeCoverage({ type: 'amo', ceiling: '0' })).toEqual({ type: 'amo', ceilingXof: 0 })
  })

  it('reads a ceiling in the currency it is typed in, and keeps nothing finer than its decimals', () => {
    const inEuros = (ceiling: string) => normalizeCoverageIn({ type: 'amo', ceiling }, 'EUR')?.ceilingXof
    expect(inEuros('1 500,50')).toBe(150_050)
    expect(inEuros('1500.5')).toBe(150_050)
    expect(inEuros('1.005')).toBeUndefined()
    expect(normalizeCoverage({ type: 'amo', ceiling: '12.5' })).toEqual({ type: 'amo' })
    expect(coverageInputFromPatientIn({ type: 'amo', ceilingXof: 150_050 }, 'EUR').ceiling).toBe(
      '1500.5',
    )
  })

  it('validity dates: kept for an INSURER, dropped for a non-insurer type (matches the UI)', () => {
    expect(normalizeCoverage({ type: 'amo', validFrom: '2026-01-01', validTo: '2026-12-31' })).toEqual({
      type: 'amo',
      validFrom: '2026-01-01',
      validTo: '2026-12-31',
    })
    // program shows no validity dates → the leftover date is dropped (program itself stays valid).
    expect(normalizeCoverage({ type: 'program', validFrom: '2026-01-01' })).toEqual({ type: 'program' })
    // self-pay: nothing survives → no coverage stored.
    expect(normalizeCoverage({ type: 'self-pay', validFrom: '2026-01-01' })).toBeUndefined()
  })

  it('notes: kept for every type except self-pay (a hidden leftover is not stored)', () => {
    expect(normalizeCoverage({ type: 'indigent', notes: 'Attestation' })).toEqual({
      type: 'indigent',
      notes: 'Attestation',
    })
    // The user typed a note under AMO then switched back to self-pay → note hidden, not stored.
    expect(normalizeCoverage({ type: 'self-pay', notes: 'Résidu' })).toBeUndefined()
  })

  it('NON-insurer type: the insurer fields are DROPPED (no leftover state)', () => {
    // The user entered a rate under AMO then switched to the program free-care type.
    const c = normalizeCoverage({
      type: 'program',
      payer: 'CANAM',
      ratePercent: '70',
      directBilling: true,
      notes: 'Gratuité CPN',
    })
    expect(c).toEqual({ type: 'program', notes: 'Gratuité CPN' })
  })

  it('directBilling/verified false → not stored (minimal object)', () => {
    expect(
      normalizeCoverage({ type: 'amo', payer: 'X', directBilling: false, verified: false }),
    ).toEqual({ type: 'amo', payer: 'X' })
  })
})

describe('coverageInputFromPatient', () => {
  it('no coverage → defaults to self-pay', () => {
    expect(coverageInputFromPatient()).toEqual({ type: 'self-pay' })
  })

  it('FULL round-trip: coverage → form input → normalisation gives back the same coverage', () => {
    // Every field exercised → proves coverageInputFromPatient forgets none of them.
    const original = {
      type: 'amo',
      payer: 'CANAM',
      memberId: 'AMO-1',
      category: 'Salariée secteur privé',
      ratePercent: 70,
      ceilingXof: 150000,
      directBilling: true,
      validFrom: '2026-01-01',
      validTo: '2026-12-31',
      verified: true,
      notes: 'Carte à jour',
    } as const
    expect(normalizeCoverage(coverageInputFromPatient(original))).toEqual(original)
  })
})

describe('coverageForSave — reset an insurer back to self-pay', () => {
  it('sends a real coverage as-is', () => {
    expect(coverageForSave({ type: 'amo', memberId: 'X' }, undefined)).toEqual({
      type: 'amo',
      memberId: 'X',
    })
  })

  /**
   * The bug this exists for: resetting an insured patient to self-pay must ERASE the insurer.
   * `normalizeCoverage` returns undefined for bare self-pay, and undefined is stripped from the
   * patch — so without an explicit clearing value the old insurer survives.
   */
  it('clears a previously insured patient with an explicit self-pay', () => {
    expect(coverageForSave({ type: 'self-pay' }, { type: 'amo', memberId: 'X' })).toEqual({
      type: 'self-pay',
    })
  })

  it('sends undefined when there is nothing to clear (create, or already self-pay)', () => {
    expect(coverageForSave({ type: 'self-pay' }, undefined)).toBeUndefined()
    expect(coverageForSave({ type: 'self-pay' }, { type: 'self-pay' })).toBeUndefined()
  })
})
