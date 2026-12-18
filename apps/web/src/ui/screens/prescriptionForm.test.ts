import { afterEach, describe, expect, it, vi } from 'vitest'
import { setActiveLocale } from '@/i18n/locale'
import {
  type DraftLine,
  canIssueLines,
  canIssuePrescription,
  draftDose,
  emptyLine,
  failedSafetyReadsNeeded,
  lineState,
  linesFromMedication,
  parsePositiveAmount,
  parsePositiveInt,
  toMedicationLine,
} from './prescriptionForm'
import { S } from '@/i18n'

function draft(over: Partial<DraftLine> = {}): DraftLine {
  return { ...emptyLine(), ...over }
}

afterEach(() => setActiveLocale('fr'))

describe('parsePositiveInt', () => {
  it('accepts a positive integer', () => {
    expect(parsePositiveInt('7')).toBe(7)
    expect(parsePositiveInt('  14 ')).toBe(14)
  })
  it('rejects empty, zero, negative, decimal and junk', () => {
    expect(parsePositiveInt('')).toBeUndefined()
    expect(parsePositiveInt('0')).toBeUndefined()
    expect(parsePositiveInt('-3')).toBeUndefined()
    expect(parsePositiveInt('2.5')).toBeUndefined()
    expect(parsePositiveInt('abc')).toBeUndefined()
  })
  it('reads a grouped thousand as a thousand, and a trailing decimal zero as the integer', () => {
    setActiveLocale('fr')
    expect(parsePositiveInt('1.000')).toBe(1_000)
    expect(parsePositiveInt('1 000')).toBe(1_000)
    expect(parsePositiveInt('1,0')).toBe(1)
    setActiveLocale('en')
    expect(parsePositiveInt('1,000')).toBe(1_000)
    expect(parsePositiveInt('1.0')).toBe(1)
    // A dot is the decimal mark here, so `1.000` is one, not one thousand.
    expect(parsePositiveInt('1.000')).toBe(1)
  })
})

describe('toMedicationLine', () => {
  it('drops invalid duration/quantity to undefined (never persists negative/decimal/NaN)', () => {
    const line = toMedicationLine(
      draft({ label: 'X', dosage: '1/j', durationDays: '-2', quantity: '2.5' }),
    )
    expect(line.durationDays).toBeUndefined()
    expect(line.quantity).toBeUndefined()
  })
  it('keeps valid values and trims text', () => {
    const line = toMedicationLine(
      draft({ label: '  Amox  ', dosage: '  1/j ', durationDays: '7', quantity: '14', route: 'oral' }),
    )
    expect(line.label).toBe('Amox')
    expect(line.dosage).toBe('1/j')
    expect(line.durationDays).toBe(7)
    expect(line.quantity).toBe(14)
    expect(line.route).toBe('oral')
  })
})

describe('lineState', () => {
  it('is complete with label + posology', () => {
    expect(lineState(draft({ label: 'Amox', dosage: '1/j' }))).toBe('complete')
  })
  it('is blank when fully empty', () => {
    expect(lineState(draft())).toBe('blank')
  })
  it('is incomplete when a medication was selected but posology is missing', () => {
    expect(lineState(draft({ label: 'Amox' }))).toBe('incomplete')
  })
  it('is incomplete when only a posology-related field is filled', () => {
    expect(lineState(draft({ frequency: '3/j' }))).toBe('incomplete')
    expect(lineState(draft({ route: 'oral' }))).toBe('incomplete')
  })
})

describe('canIssueLines', () => {
  it('blocks issuing while a content-bearing line is incomplete (never silently drop a medication)', () => {
    expect(
      canIssueLines([draft({ label: 'Paracétamol' }), draft({ label: 'Amox', dosage: '1/j' })]),
    ).toBe(false)
  })
  it('allows issuing with a complete line plus a blank spare row', () => {
    expect(canIssueLines([draft({ label: 'Amox', dosage: '1/j' }), draft()])).toBe(true)
  })
  it('blocks with no complete line at all', () => {
    expect(canIssueLines([draft()])).toBe(false)
    expect(canIssueLines([])).toBe(false)
  })
})

/** Blocking findings hold issue until a non-blank reason is written; advisories do not. */
describe('canIssuePrescription — the gate the button reflects', () => {
  const complete = () => draft({ label: 'Amoxicilline 500 mg', dosage: '1 gélule x2/j' })
  const blocking = [{ severity: 'blocking' as const }]
  const advisory = [{ severity: 'warning' as const }]

  it('issues when the lines are complete and nothing is flagged', () => {
    expect(canIssuePrescription([complete()], [], '')).toBe(true)
  })

  it('HOLDS on a blocking finding with no reason', () => {
    expect(canIssuePrescription([complete()], blocking, '')).toBe(false)
  })

  it('a whitespace-only reason does not release it', () => {
    expect(canIssuePrescription([complete()], blocking, '   \n ')).toBe(false)
  })

  it('releases once a reason is actually written', () => {
    expect(canIssuePrescription([complete()], blocking, 'Allergie ancienne')).toBe(true)
  })

  it('an advisory finding never holds the button — only blocking does', () => {
    expect(canIssuePrescription([complete()], advisory, '')).toBe(true)
  })

  it('an incomplete line still holds it, reason or not — the two rules compose', () => {
    const incomplete = draft({ label: 'Amoxicilline', dosage: '' })
    expect(canIssuePrescription([incomplete], [], 'peu importe')).toBe(false)
    expect(canIssuePrescription([incomplete], blocking, 'peu importe')).toBe(false)
  })
})

describe('linesFromMedication', () => {
  it('round-trips a sealed line into editable draft strings', () => {
    const drafts = linesFromMedication([
      {
        code: 'AMOX-500',
        label: 'Amoxicilline 500 mg',
        dci: 'Amoxicilline',
        dosage: '1 gélule x2',
        route: 'oral',
        frequency: '2×/j',
        durationDays: 7,
        quantity: 14,
        instructions: 'après les repas',
      },
    ])
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({
      code: 'AMOX-500',
      label: 'Amoxicilline 500 mg',
      dosage: '1 gélule x2',
      route: 'oral',
      durationDays: '7',
      quantity: '14',
      instructions: 'après les repas',
    })
    expect(toMedicationLine(drafts[0])).toMatchObject({
      code: 'AMOX-500',
      dosage: '1 gélule x2',
      durationDays: 7,
      quantity: 14,
    })
  })

  it('carries the as-needed flag through a revision', () => {
    const [d] = linesFromMedication([
      { code: 'PARA-500', label: 'Paracétamol 500 mg', dosage: '1 cp', asNeeded: true },
    ])
    expect(d.asNeeded).toBe(true)
    expect(toMedicationLine(d).asNeeded).toBe(true)
    const [regular] = linesFromMedication([{ label: 'Fer', dosage: '1/j' }])
    expect(toMedicationLine(regular).asNeeded).toBeUndefined()
  })
})

describe('failedSafetyReadsNeeded — a failed read holds issuing only where a check needs it', () => {
  const none = { allergies: false, weight: false, pregnancy: false, activeTreatments: false }
  const free = { label: 'Tisane', dosage: '1 tasse' }
  const paracetamol = { code: 'PARA-500', label: 'Paracétamol 500 mg', dosage: '1 cp x3/j' }
  const ibuprofen = { code: 'IBUP-400', label: 'Ibuprofène 400 mg', dosage: '1 cp x3/j' }

  it('holds nothing when every read succeeded, or when there is no line', () => {
    expect(failedSafetyReadsNeeded([paracetamol], none, 30)).toEqual([])
    expect(failedSafetyReadsNeeded([], { ...none, allergies: true }, 30)).toEqual([])
  })

  it('a failed allergy read holds every prescription', () => {
    expect(failedSafetyReadsNeeded([free], { ...none, allergies: true }, 30)).toEqual(['allergies'])
  })

  it('a failed active-treatments read holds every prescription', () => {
    expect(failedSafetyReadsNeeded([paracetamol], { ...none, activeTreatments: true }, 30)).toEqual([
      'activeTreatments',
    ])
  })

  it('a failed weight read holds a dose-checked drug and nothing else', () => {
    expect(failedSafetyReadsNeeded([paracetamol], { ...none, weight: true }, 30)).toEqual(['weight'])
    expect(failedSafetyReadsNeeded([free], { ...none, weight: true }, 30)).toEqual([])
  })

  it('a failed pregnancy read holds a drug with a pregnancy rule and nothing else', () => {
    expect(failedSafetyReadsNeeded([ibuprofen], { ...none, pregnancy: true }, 30)).toEqual(['pregnancy'])
    expect(failedSafetyReadsNeeded([free], { ...none, pregnancy: true }, 30)).toEqual([])
  })

  it('holds nothing when this build does not run the checks', () => {
    vi.stubEnv('VITE_DISABLE_CLINICAL_SAFETY', 'true')
    try {
      expect(
        failedSafetyReadsNeeded(
          [paracetamol],
          { allergies: true, weight: true, pregnancy: true, activeTreatments: true },
          30,
        ),
      ).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('structured dose — the posology as numbers', () => {
  const para = { code: 'PARA-500', label: 'Paracétamol 500 mg', form: 'tablet' as const }

  it('reads an amount with a comma or a dot, and nothing else', () => {
    expect(parsePositiveAmount('0,5')).toBe(0.5)
    expect(parsePositiveAmount('2.5')).toBe(2.5)
    expect(parsePositiveAmount('1')).toBe(1)
    for (const bad of ['', '0', '-1', '1/2', 'un', '1,5,2'])
      expect(parsePositiveAmount(bad)).toBeUndefined()
  })

  it('reads a grouped thousand, and does not turn a dotted thousand into one', () => {
    setActiveLocale('fr')
    expect(parsePositiveAmount('1 000')).toBe(1_000)
    expect(parsePositiveAmount('2,500')).toBe(2.5)
    // `1.000` used to be stored as 1. On a French screen it could be one or one thousand.
    expect(parsePositiveAmount('1.000')).toBeUndefined()
    setActiveLocale('en')
    expect(parsePositiveAmount('1.000')).toBe(1)
    expect(parsePositiveAmount('1,000')).toBeUndefined()
  })

  it('is none when both numbers are empty, and invalid when only one is typed or out of range', () => {
    expect(draftDose(draft(para))).toBe('none')
    expect(draftDose(draft({ ...para, doseAmount: '1' }))).toBe('invalid')
    expect(draftDose(draft({ ...para, timesPerDay: '3' }))).toBe('invalid')
    expect(draftDose(draft({ ...para, doseAmount: '1', timesPerDay: '25' }))).toBe('invalid')
    expect(draftDose(draft({ ...para, doseAmount: '1', timesPerDay: '1,5' }))).toBe('invalid')
    expect(draftDose(draft({ ...para, doseAmount: '1', timesPerDay: '3' }))).toEqual({
      amount: 1,
      unit: 'unit',
      timesPerDay: 3,
    })
  })

  it('makes a row complete from the numbers alone, and writes its posology from them', () => {
    const row = draft({ ...para, doseAmount: '2', timesPerDay: '3' })
    expect(lineState(row)).toBe('complete')
    const line = toMedicationLine(row)
    expect(line.dose).toEqual({ amount: 2, unit: 'unit', timesPerDay: 3 })
    expect(line.dosage).toBe(`2 ${S.prescription.dose.units.tablet.other}`)
    expect(line.frequency).toBe('3 fois par jour')
  })

  it('keeps the prescriber’s own texts when they wrote them', () => {
    const line = toMedicationLine(
      draft({
        ...para,
        dosage: '1 cp matin, midi et soir',
        frequency: '3×/j',
        doseAmount: '1',
        timesPerDay: '3',
      }),
    )
    expect(line.dosage).toBe('1 cp matin, midi et soir')
    expect(line.frequency).toBe('3×/j')
    expect(line.dose).toEqual({ amount: 1, unit: 'unit', timesPerDay: 3 })
  })

  it('holds a row whose numbers cannot be read, even with a written posology', () => {
    const row = draft({ ...para, dosage: '1 cp', doseAmount: '1' })
    expect(lineState(row)).toBe('incomplete')
    expect(canIssueLines([row])).toBe(false)
    expect(lineState(draft({ doseAmount: '1', timesPerDay: '2' }))).toBe('incomplete')
  })

  it('writes an as-needed line as its most takes a day, with its reason', () => {
    const line = toMedicationLine(
      draft({
        ...para,
        asNeeded: true,
        asNeededReason: ' si fièvre ',
        doseAmount: '1',
        timesPerDay: '4',
      }),
    )
    expect(line.frequency).toBe('jusqu’à 4 fois par jour')
    expect(line.asNeededReason).toBe('si fièvre')
    // A reason left from an unticked "as needed" is not carried.
    expect(
      toMedicationLine(draft({ ...para, dosage: '1 cp', asNeededReason: 'si fièvre' })).asNeededReason,
    ).toBeUndefined()
  })

  it('names milligrams and millilitres, and a unit of any other form', () => {
    expect(
      toMedicationLine(draft({ ...para, doseAmount: '0,5', doseUnit: 'mL', timesPerDay: '1' })).dosage,
    ).toBe('0,5 mL')
    expect(
      toMedicationLine(draft({ label: 'Sirop', form: 'syrup', doseAmount: '1', timesPerDay: '1' }))
        .dosage,
    ).toBe(`1 ${S.prescription.dose.units.unit.one}`)
    expect(toMedicationLine(draft({ ...para, doseAmount: '1', timesPerDay: '1' })).frequency).toBe(
      '1 fois par jour',
    )
  })

  it('round-trips a structured line through a revision', () => {
    const [d] = linesFromMedication([
      {
        ...para,
        dosage: '1 comprimé',
        asNeeded: true,
        asNeededReason: 'si douleur',
        dose: { amount: 1, unit: 'unit', timesPerDay: 3 },
      },
    ])
    expect(d).toMatchObject({
      doseAmount: '1',
      doseUnit: 'unit',
      timesPerDay: '3',
      asNeededReason: 'si douleur',
    })
    expect(toMedicationLine(d)).toMatchObject({
      dosage: '1 comprimé',
      asNeededReason: 'si douleur',
      dose: { amount: 1, unit: 'unit', timesPerDay: 3 },
    })
  })
})
