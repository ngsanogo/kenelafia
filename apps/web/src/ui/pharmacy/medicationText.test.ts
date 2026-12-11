import { describe, expect, it } from 'vitest'
import { getMedication } from '@kenelafia/domain/prescriptionCatalog'
import { catalogMedicationLabel, medicationFormLabel, stockUnitLabel } from './medicationText'

/** A French prescription read "Paracétamol tablet 500 mg", and stock was counted in "tablet". */
describe('medicine text in the reader’s language', () => {
  it('names a catalogue medicine with its French dose form', () => {
    const para = getMedication('PARA-500')
    const syrup = getMedication('PARA-SIROP')
    if (!para || !syrup) throw new Error('catalogue entries missing')
    expect(catalogMedicationLabel(para)).toBe('Paracétamol comprimé 500 mg')
    expect(catalogMedicationLabel(syrup)).toBe('Paracétamol sirop 120 mg/5 mL')
  })

  it('every stored dose-form code has its own French label', () => {
    expect(
      (['tablet', 'capsule', 'syrup', 'injectable', 'ointment', 'solution', 'other'] as const).map(
        medicationFormLabel,
      ),
    ).toEqual(['comprimé', 'gélule', 'sirop', 'injectable', 'pommade', 'solution', 'autre forme'])
  })

  it('a stock unit stored as a dose-form code reads in French; a typed unit reads as typed', () => {
    expect(stockUnitLabel('tablet')).toBe('comprimé')
    expect(stockUnitLabel('capsule')).toBe('gélule')
    expect(stockUnitLabel('flacon')).toBe('flacon')
  })
})
