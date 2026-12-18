import { afterEach, describe, expect, it } from 'vitest'
import { setActiveLocale } from '@/i18n/locale'
import { S } from '@/i18n'
import { COVERAGE_TYPES } from '@kenelafia/domain/coverage'
import { coverageShortLabel, coverageTypeLabel, describeCoverage } from './coverageLabels'
import { moneyText } from '@/ui/common/moneyText'

describe('coverage labels (moved from @kenelafia/domain)', () => {
  afterEach(() => setActiveLocale('fr'))

  it('every catalog type resolves to real text, never the raw code', () => {
    // Parity oracle: adding a CoverageType without a label is a compile error (Record is
    // exhaustive), and a blank/echoed label goes red here.
    for (const type of COVERAGE_TYPES) {
      expect(coverageTypeLabel(type).trim()).not.toBe('')
      expect(coverageTypeLabel(type)).not.toBe(type)
    }
  })

  it('coverageShortLabel: type + insurer when payer is set, type alone otherwise (never "· undefined")', () => {
    expect(coverageShortLabel({ type: 'amo', payer: 'CANAM' })).toContain('CANAM')
    expect(coverageShortLabel({ type: 'amo' })).not.toContain('·') // insurer type WITHOUT a payer → no separator
    expect(coverageShortLabel({ type: 'indigent' })).not.toContain('·')
  })

  it('describeCoverage: aggregates type, member no., rate, direct billing, and the verification status', () => {
    const s = describeCoverage(
      { type: 'amo', payer: 'CANAM', memberId: 'AMO-1', ratePercent: 70, directBilling: true },
      'XOF',
    )
    expect(s).toContain('CANAM')
    expect(s).toContain('AMO-1')
    expect(s).toContain('70 %')
    expect(s).toContain(S.coverage.directBillingShort) // direct billing actually shown
    expect(s).toContain(S.coverage.declaredBadge) // not verified → « Déclaré (à vérifier) »
  })

  it('describeCoverage: writes the rate in the language of the screen', () => {
    setActiveLocale('fr')
    expect(describeCoverage({ type: 'amo', ratePercent: 80.5 }, 'XOF')).toContain('80,5 %')
    setActiveLocale('en')
    expect(describeCoverage({ type: 'amo', ratePercent: 80.5 }, 'XOF')).toContain('80.5 %')
  })

  it('describeCoverage: formats the ceiling with the product money formatter', () => {
    for (const currency of ['XOF', 'EUR']) {
      expect(describeCoverage({ type: 'amo', ceilingXof: 150000 }, currency)).toContain(
        moneyText(150000, currency),
      )
    }
  })

  it('describeCoverage: « Vérifié » once the entitlements are confirmed', () => {
    expect(describeCoverage({ type: 'amo', payer: 'CANAM', verified: true }, 'XOF')).toContain(
      S.coverage.verifiedBadge,
    )
  })
})
