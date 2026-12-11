/**
 * Cabinet examinations recorded on the visit. Local `code` is identity; LOINC is a candidate
 * crosswalk (§7). Source language = French.
 */
import type { ValueType } from '@kenelafia/core/valueType'

export interface ExamCatalogEntry {
  /** Stable local identity, frozen onto the Observation. Never renumbered. */
  code: string
  frLabel: string
  frLabelShort: string
  section: string
  valueType: ValueType
  unit?: string
  unitCode?: string
  /**
   * LOINC — CANDIDATE, unverified until a clinician signs the pack. Absent where no LOINC term was
   * found to say the same thing. Every code here has its LOINC name in `loincNames.ts`.
   */
  loinc?: string
}

export const EXAM_CATALOG: readonly ExamCatalogEntry[] = [
  {
    code: 'vision-loin',
    frLabel: 'Acuité visuelle de loin (décimal)',
    frLabelShort: 'AV loin',
    section: 'Ophtalmologie',
    valueType: 'quantity',
    unit: 'décimal',
    unitCode: '{decimal}',
    loinc: '28631-0',
  },
  {
    code: 'vision-loin-od',
    frLabel: 'Acuité visuelle de loin — œil droit',
    frLabelShort: 'AV loin OD',
    section: 'Ophtalmologie',
    valueType: 'quantity',
    unit: 'décimal',
    unitCode: '{decimal}',
    loinc: '79882-7',
  },
  {
    code: 'vision-loin-og',
    frLabel: 'Acuité visuelle de loin — œil gauche',
    frLabelShort: 'AV loin OG',
    section: 'Ophtalmologie',
    valueType: 'quantity',
    unit: 'décimal',
    unitCode: '{decimal}',
    loinc: '79881-9',
  },
  {
    code: 'vision-pres',
    frLabel: 'Acuité visuelle de près (décimal)',
    frLabelShort: 'AV près',
    section: 'Ophtalmologie',
    valueType: 'quantity',
    unit: 'décimal',
    unitCode: '{decimal}',
  },
  {
    code: 'ishihara',
    frLabel: 'Test d’Ishihara (planches reconnues)',
    frLabelShort: 'Ishihara',
    section: 'Ophtalmologie',
    valueType: 'integer',
    unit: '{plates}',
    unitCode: '{plates}',
  },
] as const

const BY_CODE = new Map(EXAM_CATALOG.map((e) => [e.code, e]))

export function findExam(code: string): ExamCatalogEntry | undefined {
  return BY_CODE.get(code)
}
