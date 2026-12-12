import { describe, it, expect, vi } from 'vitest'
import type { ThresholdDef } from '@/clinical/types'

/**
 * Proves the SNIS anaemia indicator derives its cutoff from the SIGNED content pack (SSOT), not
 * from a literal in reports/snis.ts. The join must live inside the signed perimeter so the
 * report and the clinical alert can never quietly disagree when a clinician re-signs the threshold.
 *
 * Mechanism: `thresholdsFor` is mocked to a mutable fabricated pack. A patient at Hb 10 is NOT
 * anaemic under a mocked `< 9` — but WOULD be under the former hardcoded `< 11`. Count and label
 * must both follow the mocked pack; a re-introduced literal `11` fails this file (count 2, label
 * "11"). It lives in its own file on purpose: mocking the registry file-wide would break the
 * real-pack assertions in `snis.test.ts` (which pin the shipped threshold of 11).
 */
let packThresholds: ThresholdDef[] = []
vi.mock('@/clinical/registry', () => ({
  thresholdsFor: () => packThresholds,
}))

import { buildSnisReport, anemiaBoundFrom, type SnisInput } from './snis'

const threshold = (over: Partial<ThresholdDef>): ThresholdDef => ({
  conceptCode: 'taux-hemoglobine',
  level: 'warning',
  class: 'normal',
  rule: 'fabricated',
  source: 'fabricated',
  ...over,
})

const input: SnisInput = {
  siteName: 'CSCOM Test',
  periodStart: '2026-07-01',
  periodEnd: '2026-07-31',
  encounters: [
    { patientId: 'a', typeText: 'CPN1', date: '2026-07-03', finished: true },
    { patientId: 'b', typeText: 'CPN1', date: '2026-07-05', finished: true },
  ],
  observations: [
    { patientId: 'a', conceptCode: 'taux-hemoglobine', value: 8, date: '2026-07-03' }, // < 9 → anaemic under the mocked pack
    { patientId: 'b', conceptCode: 'taux-hemoglobine', value: 10, date: '2026-07-05' }, // ≥ 9 (anaemic only under a hardcoded 11)
  ],
  diagnoses: [],
}

const anemie = (report: ReturnType<typeof buildSnisReport>) =>
  report.indicators.find((i) => i.key === 'anemie')

describe('SNIS anaemia cutoff is read from the signed pack, not hardcoded (#367)', () => {
  it('counts only patients below the pack bound (9), not the former literal 11', () => {
    packThresholds = [threshold({ predicate: { op: '<', value: 9 } })]
    // Mocked < 9 ⇒ only patient a (Hb 8). A hardcoded 11 would also count b (Hb 10) ⇒ 2.
    expect(anemie(buildSnisReport(input))?.value).toBe(1)
  })

  it('labels the indicator with the pack bound and operator', () => {
    packThresholds = [threshold({ predicate: { op: '<', value: 9 } })]
    expect(anemie(buildSnisReport(input))?.label).toBe('Anémie (Hb < 9 g/dL)')
  })

  it('an inclusive bound (≤) is honoured in the count and spelled in the label', () => {
    packThresholds = [threshold({ predicate: { op: '<=', value: 10 } })]
    const row = anemie(buildSnisReport(input))
    expect(row?.value).toBe(2) // Hb 10 sits ON the inclusive bound; a `<` comparator would drop it.
    expect(row?.label).toBe('Anémie (Hb ≤ 10 g/dL)')
  })

  it('REFUSES a pack whose only haemoglobin bound is the critical one (no silent redefinition)', () => {
    // A `referenceBandFor`-style fallback would quietly turn the anaemia row into a SEVERE-anaemia
    // count (< 7) in a DHIS2 export that ships no label. Refusing is the only honest behaviour.
    packThresholds = [
      threshold({ level: 'critical', class: 'critical', predicate: { op: '<', value: 7 } }),
    ]
    expect(() => buildSnisReport(input)).toThrow(/no normal-class lower haemoglobin bound/)
  })

  it('REFUSES an empty pack (fail closed, never "0 anaemia cases")', () => {
    packThresholds = []
    expect(() => buildSnisReport(input)).toThrow(/no normal-class lower haemoglobin bound/)
  })
})

describe('anemiaBoundFrom — selection semantics over a fabricated pack', () => {
  it('picks the MILDEST normal lower bound and ignores critical/absolute entries', () => {
    const picked = anemiaBoundFrom([
      threshold({ class: 'absolute' }), // plausibility gate, no predicate
      threshold({ level: 'critical', class: 'critical', predicate: { op: '<', value: 7 } }),
      threshold({ predicate: { op: '<', value: 10 } }),
      threshold({ predicate: { op: '<', value: 11 } }),
    ])
    expect(picked).toEqual({ op: '<', value: 11 })
  })

  it('ignores upper bounds — polycythaemia is not anaemia', () => {
    expect(() => anemiaBoundFrom([threshold({ predicate: { op: '>=', value: 16 } })])).toThrow(
      /SNIS anaemia indicator/,
    )
  })
})
