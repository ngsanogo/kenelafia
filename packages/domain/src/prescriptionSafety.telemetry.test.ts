import { describe, expect, expectTypeOf, it } from 'vitest'
import type { TelemetrySafetyRule } from '@kenelafia/api-contract'
import { safetyRulesAt, type SafetyFinding, type SafetyFindingKind } from './prescriptionSafety'

describe('prescription alert counters', () => {
  it('count under every finding kind, and under nothing else', () => {
    // A kind added on one side only fails the typecheck: its alerts would be counted under no rule,
    // or the server would refuse them.
    expectTypeOf<SafetyFindingKind>().toEqualTypeOf<TelemetrySafetyRule>()
  })

  it('name each rule met at a severity once, however many lines meet it', () => {
    const finding = (kind: SafetyFindingKind, severity: SafetyFinding['severity'], lineIndex: number) =>
      ({ kind, severity, lineIndex, lineLabel: `line ${lineIndex}` }) satisfies SafetyFinding
    const findings = [
      finding('allergy-class', 'blocking', 0),
      finding('allergy-class', 'blocking', 2),
      finding('interaction', 'blocking', 1),
      finding('dose-unverifiable', 'warning', 0),
    ]
    expect(safetyRulesAt(findings, 'blocking')).toEqual(['allergy-class', 'interaction'])
    expect(safetyRulesAt(findings, 'warning')).toEqual(['dose-unverifiable'])
    expect(safetyRulesAt([], 'blocking')).toEqual([])
  })
})
