/** Cabinet examinations (vision, colour) — recorded on the consultation, not as a lab order. */
import { EXAM_CATALOG } from '@kenelafia/domain/reference/examCatalog'
import type { ConceptDef } from './types'

export const EXAM_CONCEPTS: ConceptDef[] = EXAM_CATALOG.map((e) => ({
  code: e.code,
  frLabel: e.frLabel,
  frLabelShort: e.frLabelShort,
  valueType: e.valueType,
  section: e.section,
  unit: e.unit,
  unitCode: e.unitCode,
  coding: e.loinc ? { loinc: e.loinc } : undefined,
}))
