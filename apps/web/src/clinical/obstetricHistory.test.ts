import { describe, expect, it } from 'vitest'
import { gpaCoherenceIssues, lmpFromReportedDelivery } from './obstetric'

/** Obstetric history: reported dates and partial GPA without forcing invented figures. */

describe('lmpFromReportedDelivery', () => {
  it('reconstructs the LMP from a reported delivery at a reported term', () => {
    expect(lmpFromReportedDelivery('2025-03-10', 38)).toBe('2024-06-17')
  })

  it('accounts for the odd days', () => {
    expect(lmpFromReportedDelivery('2025-03-10', 38, 3)).toBe('2024-06-14')
  })

  it('refuses a term below viability — a recollection that vague is not a date', () => {
    expect(lmpFromReportedDelivery('2025-03-10', 12)).toBeNull()
  })

  it('refuses a term beyond any plausible pregnancy', () => {
    expect(lmpFromReportedDelivery('2025-03-10', 46)).toBeNull()
  })

  it('refuses out-of-range odd days rather than silently normalising them', () => {
    expect(lmpFromReportedDelivery('2025-03-10', 38, 7)).toBeNull()
    expect(lmpFromReportedDelivery('2025-03-10', 38, -1)).toBeNull()
  })

  it('refuses non-finite input instead of returning an Invalid Date string', () => {
    expect(lmpFromReportedDelivery('2025-03-10', Number.NaN)).toBeNull()
  })

  it('crosses a leap day without drifting', () => {
    expect(lmpFromReportedDelivery('2024-06-01', 40)).toBe('2023-08-26')
  })
})

describe('gpaCoherenceIssues — the full rule the signed pack states', () => {
  it('accepts a coherent set', () => {
    expect(
      gpaCoherenceIssues({
        gravida: 5,
        para: 3,
        abortions: 2,
        termBirths: 2,
        pretermBirths: 1,
        livingChildren: 3,
      }),
    ).toEqual([])
  })

  it('flags parity above gravidity', () => {
    expect(gpaCoherenceIssues({ gravida: 2, para: 3 })).toContain('para-exceeds-gravida')
  })

  it('flags term + preterm above parity', () => {
    expect(gpaCoherenceIssues({ para: 2, termBirths: 2, pretermBirths: 1 })).toContain(
      'births-exceed-para',
    )
  })

  it('flags parity + abortions above gravidity', () => {
    expect(gpaCoherenceIssues({ gravida: 3, para: 2, abortions: 2 })).toContain(
      'para-plus-abortions-exceed-gravida',
    )
  })

  it('flags more living children than births carried to viability', () => {
    expect(gpaCoherenceIssues({ para: 1, livingChildren: 2 })).toContain('living-exceed-births')
  })

  it('flags more stillbirths than parity', () => {
    expect(gpaCoherenceIssues({ para: 1, stillbirths: 2 })).toContain('stillbirths-exceed-para')
  })

  it('treats a MISSING figure as silence, not as an error — half the histories are incomplete', () => {
    expect(gpaCoherenceIssues({ gravida: 3 })).toEqual([])
    expect(gpaCoherenceIssues({})).toEqual([])
    expect(gpaCoherenceIssues({ gravida: 3, para: Number.NaN })).toEqual([])
  })

  it('accepts twins: one gravidity, two births', () => {
    expect(gpaCoherenceIssues({ gravida: 1, para: 1, termBirths: 1, livingChildren: 1 })).toEqual([])
  })
})
