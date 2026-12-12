import { describe, expect, it } from 'vitest'
import type { MedicationLine } from './entities'
import {
  deriveActivePrescriptionStatus,
  formatMedicationLabel,
  hasRemainingToDispense,
  isLineFullyDispensed,
  isPrescribableLine,
  isPrescriptionExpired,
  isTreatmentOngoing,
  prescriptionEndDate,
  prescriptionHasPendingLines,
  prescriptionStanding,
  remainingQuantity,
  supersededPrescriptionIds,
} from './prescription'

function line(over: Partial<MedicationLine> = {}): MedicationLine {
  return { label: 'Paracétamol 500 mg', dosage: '1 comprimé x3/j', ...over }
}

describe('isPrescribableLine', () => {
  it('requires both a label and a posology', () => {
    expect(isPrescribableLine({ label: 'X', dosage: '1/j' })).toBe(true)
    expect(isPrescribableLine({ label: '  ', dosage: '1/j' })).toBe(false)
    expect(isPrescribableLine({ label: 'X', dosage: '   ' })).toBe(false)
    expect(isPrescribableLine({ label: '', dosage: '' })).toBe(false)
  })
})

describe('formatMedicationLabel', () => {
  it('uses the label when present', () => {
    expect(formatMedicationLabel(line({ label: 'Amoxicilline 500 mg' }))).toBe('Amoxicilline 500 mg')
  })
  it('falls back to INN + strength when the label is empty', () => {
    expect(formatMedicationLabel(line({ label: '', dci: 'Amoxicilline', strength: '500 mg' }))).toBe(
      'Amoxicilline 500 mg',
    )
  })
})

describe('isLineFullyDispensed', () => {
  it('is false without a prescribed quantity', () => {
    expect(isLineFullyDispensed(line({ quantity: undefined, dispensedQuantity: 5 }))).toBe(false)
  })
  it('compares dispensed vs prescribed quantity', () => {
    expect(isLineFullyDispensed(line({ quantity: 10, dispensedQuantity: 9 }))).toBe(false)
    expect(isLineFullyDispensed(line({ quantity: 10, dispensedQuantity: 10 }))).toBe(true)
    expect(isLineFullyDispensed(line({ quantity: 10, dispensedQuantity: 12 }))).toBe(true)
    expect(isLineFullyDispensed(line({ quantity: 10 }))).toBe(false)
  })
})

describe('remainingQuantity / hasRemainingToDispense', () => {
  it('computes remaining and detects fully dispensed lines', () => {
    expect(remainingQuantity(line({ quantity: 21, dispensedQuantity: 6 }))).toBe(15)
    expect(hasRemainingToDispense(line({ quantity: 21, dispensedQuantity: 21 }))).toBe(false)
    expect(hasRemainingToDispense(line())).toBe(true)
  })
})

describe('prescriptionHasPendingLines', () => {
  it('is true when at least one line can still be dispensed', () => {
    expect(
      prescriptionHasPendingLines([
        line({ quantity: 10, dispensedQuantity: 10 }),
        line({ quantity: 5, dispensedQuantity: 2 }),
      ]),
    ).toBe(true)
  })
})

describe('deriveActivePrescriptionStatus', () => {
  it('is active when at least one line is not fully dispensed', () => {
    expect(
      deriveActivePrescriptionStatus([
        line({ quantity: 10, dispensedQuantity: 10 }),
        line({ quantity: 10, dispensedQuantity: 3 }),
      ]),
    ).toBe('active')
  })
  it('is completed only when every line carries a quantity and is fully dispensed', () => {
    expect(
      deriveActivePrescriptionStatus([
        line({ quantity: 10, dispensedQuantity: 10 }),
        line({ quantity: 5, dispensedQuantity: 5 }),
      ]),
    ).toBe('completed')
  })
  it('stays active when a line has no prescribed quantity (cannot be "fully dispensed")', () => {
    expect(deriveActivePrescriptionStatus([line({ quantity: undefined })])).toBe('active')
  })
  it('is active for an empty prescription', () => {
    expect(deriveActivePrescriptionStatus([])).toBe('active')
  })
})

describe('prescriptionEndDate', () => {
  it('is prescribedAt + the longest line duration when every line is bounded', () => {
    // Two lines: 7 and 30 days. The prescription runs until its longest line ends.
    expect(
      prescriptionEndDate({
        prescribedAt: '2026-01-10T00:00:00.000Z',
        lines: [line({ durationDays: 7 }), line({ durationDays: 30 })],
      }),
    ).toBe('2026-02-09T00:00:00.000Z') // 2026-01-10 + 30 days
  })
  it('is undefined when any line is open-ended (chronic treatment must never be silently hidden)', () => {
    expect(
      prescriptionEndDate({
        prescribedAt: '2026-01-10T00:00:00.000Z',
        lines: [line({ durationDays: 30 }), line({ durationDays: undefined })],
      }),
    ).toBeUndefined()
    // A zero / negative duration is not a real bound either.
    expect(
      prescriptionEndDate({
        prescribedAt: '2026-01-10T00:00:00.000Z',
        lines: [line({ durationDays: 0 })],
      }),
    ).toBeUndefined()
  })
  it('is undefined for an empty prescription or an unparseable date', () => {
    expect(prescriptionEndDate({ prescribedAt: '2026-01-10T00:00:00.000Z', lines: [] })).toBeUndefined()
    expect(
      prescriptionEndDate({ prescribedAt: 'not-a-date', lines: [line({ durationDays: 5 })] }),
    ).toBeUndefined()
    // A duration past the last representable date reads as no bound, not as a crash.
    expect(
      prescriptionEndDate({
        prescribedAt: '2026-01-10T00:00:00.000Z',
        lines: [line({ durationDays: 1e12 })],
      }),
    ).toBeUndefined()
  })
})

describe('isPrescriptionExpired', () => {
  const bounded = { prescribedAt: '2026-01-10T00:00:00.000Z', lines: [line({ durationDays: 30 })] }
  it('is false before the derived end and true after it', () => {
    expect(isPrescriptionExpired(bounded, '2026-02-05T00:00:00.000Z')).toBe(false) // day 26 of 30
    expect(isPrescriptionExpired(bounded, '2026-02-15T00:00:00.000Z')).toBe(true) // past day 30
  })
  it('treats the exact end instant as still active (exclusive boundary)', () => {
    expect(isPrescriptionExpired(bounded, '2026-02-09T00:00:00.000Z')).toBe(false)
  })
  it('never expires an open-ended prescription', () => {
    const chronic = {
      prescribedAt: '2020-01-01T00:00:00.000Z',
      lines: [line({ durationDays: undefined })],
    }
    expect(isPrescriptionExpired(chronic, '2030-01-01T00:00:00.000Z')).toBe(false)
  })
})

describe('prescriptionStanding', () => {
  const prescribedAt = '2026-01-10T00:00:00.000Z'
  const later = '2026-06-01T00:00:00.000Z'
  const course = [line({ durationDays: 5 })]
  const forLife = [line()]
  const standing = (status: 'active' | 'completed' | 'cancelled', lines = course, superseded = false) =>
    prescriptionStanding({ status, prescribedAt, lines }, superseded, later)

  it('says that a course is over, though some of it was never handed over', () => {
    expect(standing('active')).toBe('ended')
    expect(standing('active', forLife)).toBe('ongoing')
  })

  it('says that a treatment dispensed in full goes on, as long as its course does', () => {
    expect(standing('completed', [line({ durationDays: 365 })])).toBe('ongoing')
    expect(standing('completed')).toBe('dispensed')
    expect(standing('completed', forLife)).toBe('dispensed')
  })

  it('says replaced or cancelled before anything else', () => {
    expect(standing('active', forLife, true)).toBe('superseded')
    expect(standing('cancelled', forLife)).toBe('cancelled')
  })
})

describe('isTreatmentOngoing', () => {
  const prescribedAt = '2026-01-10T00:00:00.000Z'
  const ongoing = (
    status: 'active' | 'completed' | 'cancelled',
    lines: ReturnType<typeof line>[],
    now: string,
  ): boolean => isTreatmentOngoing({ status, prescribedAt, lines }, now)

  it('runs to the end of the course, dispensed in full or not', () => {
    const course = [line({ durationDays: 30, quantity: 60 })]
    for (const status of ['active', 'completed'] as const) {
      expect(ongoing(status, course, '2026-01-11T00:00:00.000Z')).toBe(true)
      expect(ongoing(status, course, '2026-02-09T00:00:00.000Z')).toBe(true) // the end instant
      expect(ongoing(status, course, '2026-02-09T00:00:00.001Z')).toBe(false)
    }
  })

  it('is over once cancelled, whatever the course', () => {
    expect(ongoing('cancelled', [line({ durationDays: 30 })], '2026-01-11T00:00:00.000Z')).toBe(false)
  })

  it('counts what was handed over at the entered dose when no duration was entered', () => {
    const handedOver = [
      line({ quantity: 45, dose: { amount: 2, unit: 'unit', timesPerDay: 1 } }), // 22.5 → 23 days
    ]
    expect(ongoing('completed', handedOver, '2026-02-02T00:00:00.000Z')).toBe(true)
    expect(ongoing('completed', handedOver, '2026-02-03T00:00:00.000Z')).toBe(false)
  })

  it('does not guess a course nothing measures once dispensed in full', () => {
    const now = '2026-01-11T00:00:00.000Z'
    const perDay = { amount: 1, timesPerDay: 1 }
    expect(ongoing('completed', [line({ quantity: 30 })], now)).toBe(false)
    // Milligrams are not counted in the units handed over, and an as-needed dose is only a ceiling.
    expect(ongoing('completed', [line({ quantity: 30, dose: { ...perDay, unit: 'mg' } })], now)).toBe(
      false,
    )
    expect(
      ongoing(
        'completed',
        [line({ quantity: 30, asNeeded: true, dose: { ...perDay, unit: 'unit' } })],
        now,
      ),
    ).toBe(false)
    // Not yet dispensed, the same line stays until someone stops it.
    expect(ongoing('active', [line({ quantity: 30 })], '2030-01-01T00:00:00.000Z')).toBe(true)
  })

  it('runs as long as its longest measured line', () => {
    const lines = [line({ quantity: 10 }), line({ durationDays: 5 }), line({ durationDays: 20 })]
    expect(ongoing('completed', lines, '2026-01-25T00:00:00.000Z')).toBe(true)
    expect(ongoing('completed', lines, '2026-01-31T00:00:00.000Z')).toBe(false)
  })
})

describe('supersededPrescriptionIds', () => {
  it('names every prescription a live revision replaced, whatever the revision status', () => {
    const ids = supersededPrescriptionIds([
      { del: 0 },
      { del: 0, supersedes: 'rx-a' },
      { del: 0, supersedes: 'rx-b' },
    ])
    expect([...ids].sort()).toEqual(['rx-a', 'rx-b'])
  })

  it('ignores a deleted revision', () => {
    expect(supersededPrescriptionIds([{ del: 1, supersedes: 'rx-a' }]).size).toBe(0)
  })
})
