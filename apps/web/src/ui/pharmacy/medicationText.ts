import type { MedicationForm, MedicationStatement } from '@kenelafia/domain/entities'
import type { MedicationCatalogItem } from '@kenelafia/domain/prescriptionCatalog'
import { S, fmt } from '@/i18n'

/**
 * Medicines as the reader reads them. The catalogue and the stock store a dose form as an English
 * code (`tablet`, `syrup`); a label built from it read "Paracétamol tablet 500 mg" on a French
 * prescription, and stock was counted in "tablet". Codes stay as stored; only the text changes.
 */

const FORMS: readonly MedicationForm[] = [
  'tablet',
  'capsule',
  'syrup',
  'injectable',
  'ointment',
  'solution',
  'other',
]

function isMedicationForm(value: string): value is MedicationForm {
  return (FORMS as readonly string[]).includes(value)
}

/** A dose form in the reader's language. */
export function medicationFormLabel(form: MedicationForm): string {
  return S.pharmacy.form[form]
}

/** A catalogue medicine as a prescription line names it: "Paracétamol comprimé 500 mg". */
export function catalogMedicationLabel(m: MedicationCatalogItem): string {
  return [m.dci, medicationFormLabel(m.form), m.strength].filter(Boolean).join(' ')
}

/** A stock unit: a dose-form code reads in the reader's language, anything typed reads as typed. */
export function stockUnitLabel(unit: string): string {
  return isMedicationForm(unit) ? medicationFormLabel(unit) : unit
}

/** A treatment taken outside this facility's prescriptions, with where it comes from. */
export function externalTreatmentLabel(s: Pick<MedicationStatement, 'label' | 'source'>): string {
  return fmt(S.summary.externalWithSource, {
    label: s.label,
    source: S.summary.externalSources[s.source],
  })
}
