/**
 * OMOP CDM 5.4 vocabulary seed rows: the product's own catalogue codes, the LOINC, UCUM and CVX
 * codes its catalogues carry, and the handful of concept ids the export emits. Not the Athena
 * dump. Catalogue rows use ids ≥ 2e9 so they cannot collide with Athena.
 *
 * The table and column names follow the OMOP Common Data Model 5.4 specification (OHDSI,
 * Apache-2.0: see NOTICE). No concept name or concept code is copied from the OMOP Standardized
 * Vocabularies: the rows below that carry an Athena concept id describe it in this product's own
 * words, and an operator who loads an Athena bundle replaces them with the published rows.
 *
 * ⛔ §7 — mappings are candidates until a clinician signs the content pack.
 */
import { FHIR_BASE } from '../fhir/namespace'
import { MEDICATION_CATALOG } from '../prescriptionCatalog'
import { EXAM_CATALOG } from './examCatalog'
import { loincDisplayName } from './loincNames'
import { VACCINE_CATALOG } from './vaccineCatalog'

export const OMOP_VALID_START = '1970-01-01'
export const OMOP_VALID_END = '2099-12-31'
/** First concept_id reserved for Kenelafia-assigned rows (OMOP convention: ≥ 2 billion). */
export const KENELAFIA_CONCEPT_ID_FLOOR = 2_000_000_000

export interface OmopVocabularyRow {
  vocabulary_id: string
  vocabulary_name: string
  vocabulary_reference: string
  vocabulary_version: string
  vocabulary_concept_id: number
}

export interface OmopDomainRow {
  domain_id: string
  domain_name: string
  domain_concept_id: number
}

export interface OmopConceptClassRow {
  concept_class_id: string
  concept_class_name: string
  concept_class_concept_id: number
}

export interface OmopConceptRow {
  concept_id: number
  concept_name: string
  domain_id: string
  vocabulary_id: string
  concept_class_id: string
  standard_concept: 'S' | 'C' | null
  concept_code: string
  valid_start_date: string
  valid_end_date: string
  invalid_reason: string | null
}

export interface OmopSourceToConceptMapRow {
  source_code: string
  source_concept_id: number
  source_vocabulary_id: string
  source_code_description: string
  target_concept_id: number
  target_vocabulary_id: string
  valid_start_date: string
  valid_end_date: string
  invalid_reason: string | null
}

/** FNV-1a 32-bit folded into the Kenelafia concept_id range. Stable across processes. */
export function kenelafiaConceptId(vocabularyId: string, conceptCode: string): number {
  const s = `${vocabularyId}|${conceptCode}`
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return KENELAFIA_CONCEPT_ID_FLOOR + ((h >>> 0) % 100_000_000)
}

function clipName(name: string): string {
  return name.length <= 255 ? name : name.slice(0, 255)
}

function concept(
  row: Omit<OmopConceptRow, 'valid_start_date' | 'valid_end_date' | 'invalid_reason'>,
): OmopConceptRow {
  return {
    ...row,
    concept_name: clipName(row.concept_name),
    valid_start_date: OMOP_VALID_START,
    valid_end_date: OMOP_VALID_END,
    invalid_reason: null,
  }
}

/** Vocabularies this seed installs. `vocabulary_concept_id` 0 = not resolved in Athena. */
export const OMOP_VOCABULARIES: readonly OmopVocabularyRow[] = [
  {
    vocabulary_id: 'None',
    vocabulary_name: 'No vocabulary (the unmapped concept)',
    vocabulary_reference: 'OMOP CDM 5.4',
    vocabulary_version: '5.4',
    vocabulary_concept_id: 0,
  },
  {
    vocabulary_id: 'LOINC',
    vocabulary_name: 'Logical Observation Identifiers Names and Codes',
    vocabulary_reference: 'https://loinc.org',
    vocabulary_version: 'subset-product',
    vocabulary_concept_id: 0,
  },
  {
    vocabulary_id: 'CVX',
    vocabulary_name: 'CDC Vaccine Administered (CVX)',
    vocabulary_reference: 'https://www2a.cdc.gov/vaccines/iis/iisstandards/vaccines.asp?rpt=cvx',
    vocabulary_version: 'subset-product',
    vocabulary_concept_id: 0,
  },
  {
    vocabulary_id: 'UCUM',
    vocabulary_name: 'Unified Code for Units of Measure',
    vocabulary_reference: 'https://ucum.org',
    vocabulary_version: 'subset-product',
    vocabulary_concept_id: 0,
  },
  {
    vocabulary_id: 'Gender',
    vocabulary_name: 'Gender (concept ids the export emits)',
    vocabulary_reference: 'OMOP CDM 5.4',
    vocabulary_version: '5.4',
    vocabulary_concept_id: 0,
  },
  {
    vocabulary_id: 'Visit',
    vocabulary_name: 'Visit (concept ids the export emits)',
    vocabulary_reference: 'OMOP CDM 5.4',
    vocabulary_version: '5.4',
    vocabulary_concept_id: 0,
  },
  {
    vocabulary_id: 'Type Concept',
    vocabulary_name: 'Type Concept (concept ids the export emits)',
    vocabulary_reference: 'OMOP CDM 5.4',
    vocabulary_version: '5.4',
    vocabulary_concept_id: 0,
  },
  {
    vocabulary_id: 'Kenelafia',
    vocabulary_name: 'Kenelafia local catalogue codes',
    vocabulary_reference: `${FHIR_BASE}/CodeSystem/local`,
    vocabulary_version: 'product',
    vocabulary_concept_id: 0,
  },
]

export const OMOP_DOMAINS: readonly OmopDomainRow[] = [
  { domain_id: 'Gender', domain_name: 'Gender', domain_concept_id: 0 },
  { domain_id: 'Visit', domain_name: 'Visit', domain_concept_id: 0 },
  { domain_id: 'Type Concept', domain_name: 'Type Concept', domain_concept_id: 0 },
  { domain_id: 'Measurement', domain_name: 'Measurement', domain_concept_id: 0 },
  { domain_id: 'Observation', domain_name: 'Observation', domain_concept_id: 0 },
  { domain_id: 'Drug', domain_name: 'Drug', domain_concept_id: 0 },
  { domain_id: 'Condition', domain_name: 'Condition', domain_concept_id: 0 },
  { domain_id: 'Unit', domain_name: 'Unit', domain_concept_id: 0 },
  { domain_id: 'Metadata', domain_name: 'Metadata', domain_concept_id: 0 },
]

export const OMOP_CONCEPT_CLASSES: readonly OmopConceptClassRow[] = [
  { concept_class_id: 'Gender', concept_class_name: 'Gender', concept_class_concept_id: 0 },
  { concept_class_id: 'Visit', concept_class_name: 'Visit', concept_class_concept_id: 0 },
  { concept_class_id: 'Type Concept', concept_class_name: 'Type Concept', concept_class_concept_id: 0 },
  {
    concept_class_id: 'Clinical Finding',
    concept_class_name: 'Clinical Finding',
    concept_class_concept_id: 0,
  },
  { concept_class_id: 'Medicine', concept_class_name: 'Medicine', concept_class_concept_id: 0 },
  { concept_class_id: 'CVX Vaccine', concept_class_name: 'CVX Vaccine', concept_class_concept_id: 0 },
  { concept_class_id: 'Unit', concept_class_name: 'Unit', concept_class_concept_id: 0 },
  { concept_class_id: 'Undefined', concept_class_name: 'Undefined', concept_class_concept_id: 0 },
]

/**
 * The Athena concept ids the export writes (`packages/omop-cdm/src/vocabulary.ts`), seeded so a
 * foreign key on `concept` holds before any Athena bundle is loaded. Name and code are this
 * product's own description of what the id stands for here; the code is the id itself.
 */
const EMITTED_CONCEPTS: readonly {
  id: number
  name: string
  domain: string
  vocabulary: string
  standard: 'S' | null
}[] = [
  { id: 0, name: 'Unmapped', domain: 'Metadata', vocabulary: 'None', standard: null },
  { id: 8507, name: 'Male sex', domain: 'Gender', vocabulary: 'Gender', standard: 'S' },
  { id: 8532, name: 'Female sex', domain: 'Gender', vocabulary: 'Gender', standard: 'S' },
  { id: 9202, name: 'Ambulatory visit', domain: 'Visit', vocabulary: 'Visit', standard: 'S' },
  {
    id: 32817,
    name: 'Recorded in an electronic health record',
    domain: 'Type Concept',
    vocabulary: 'Type Concept',
    standard: 'S',
  },
  {
    id: 32020,
    name: 'Diagnosis recorded during a visit',
    domain: 'Type Concept',
    vocabulary: 'Type Concept',
    standard: 'S',
  },
]

const BACKBONE: readonly OmopConceptRow[] = EMITTED_CONCEPTS.map((c) =>
  concept({
    concept_id: c.id,
    concept_name: c.name,
    domain_id: c.domain,
    vocabulary_id: c.vocabulary,
    concept_class_id: c.vocabulary === 'None' ? 'Undefined' : c.vocabulary,
    standard_concept: c.standard,
    concept_code: String(c.id),
  }),
)

function addUnique(
  into: Map<string, OmopConceptRow>,
  vocabularyId: string,
  conceptCode: string,
  name: string,
  domainId: string,
  classId: string,
  standard: 'S' | 'C' | null,
): OmopConceptRow {
  const key = `${vocabularyId}\t${conceptCode}`
  const existing = into.get(key)
  if (existing) return existing
  const row = concept({
    concept_id: kenelafiaConceptId(vocabularyId, conceptCode),
    concept_name: name,
    domain_id: domainId,
    vocabulary_id: vocabularyId,
    concept_class_id: classId,
    standard_concept: standard,
    concept_code: conceptCode,
  })
  into.set(key, row)
  return row
}

/**
 * UCUM units recorded measurements use (English names). Kept here because the clinical registry
 * lives in the web app; `registry.test.ts` fails if a concept uses a unit absent from this seed.
 */
const RECORDED_UNITS: readonly { code: string; name: string }[] = [
  { code: '%', name: 'percent' },
  { code: '/min', name: 'per minute' },
  { code: 'Cel', name: 'degree Celsius' },
  { code: '[IU]/min', name: 'international unit per minute' },
  { code: 'cm', name: 'centimeter' },
  { code: 'd', name: 'day' },
  { code: 'g/L', name: 'gram per liter' },
  { code: 'g/dL', name: 'gram per deciliter' },
  { code: 'kg', name: 'kilogram' },
  { code: 'kg/m2', name: 'kilogram per square meter' },
  { code: 'mm[Hg]', name: 'millimeter of mercury' },
  { code: 's', name: 'second' },
  { code: 'wk', name: 'week' },
  { code: '{count}', name: 'count' },
  { code: '{score}', name: 'score' },
]

/** Every seeded concept — derived from live catalogues (no second list). */
export function buildOmopConcepts(): OmopConceptRow[] {
  const byKey = new Map<string, OmopConceptRow>()
  for (const row of BACKBONE) {
    byKey.set(`${row.vocabulary_id}\t${row.concept_code}`, row)
  }

  for (const e of EXAM_CATALOG) {
    addUnique(byKey, 'Kenelafia', e.code, e.frLabel, 'Measurement', 'Clinical Finding', null)
    if (e.loinc) {
      // A LOINC code travels with its LOINC name, never with the catalogue's own label.
      const name = loincDisplayName(e.loinc)
      if (!name) throw new Error(`exam ${e.code}: LOINC code without its LOINC name`)
      addUnique(byKey, 'LOINC', e.loinc, name, 'Measurement', 'Clinical Finding', null)
    }
    if (e.unitCode) {
      addUnique(byKey, 'UCUM', e.unitCode, e.unit ?? e.unitCode, 'Unit', 'Unit', 'S')
    }
  }

  for (const u of RECORDED_UNITS) {
    addUnique(byKey, 'UCUM', u.code, u.name, 'Unit', 'Unit', 'S')
  }

  for (const v of VACCINE_CATALOG) {
    addUnique(byKey, 'Kenelafia', v.code, v.label, 'Drug', 'CVX Vaccine', null)
    if (v.cvx) addUnique(byKey, 'CVX', v.cvx, v.label, 'Drug', 'CVX Vaccine', null)
  }

  for (const m of MEDICATION_CATALOG) {
    addUnique(byKey, 'Kenelafia', m.code, m.dci, 'Drug', 'Medicine', null)
  }

  const rows = [...byKey.values()]
  const ids = rows.map((r) => r.concept_id)
  if (new Set(ids).size !== ids.length) {
    throw new Error('OMOP concept_id collision in the product vocabulary seed')
  }
  return rows
}

/** Local catalogue code → standard vocabulary concept, when a crosswalk exists. */
export function buildSourceToConceptMap(
  concepts: readonly OmopConceptRow[],
): OmopSourceToConceptMapRow[] {
  const byVocabCode = new Map(concepts.map((c) => [`${c.vocabulary_id}\t${c.concept_code}`, c]))
  const maps: OmopSourceToConceptMapRow[] = []

  const push = (
    sourceCode: string,
    sourceDesc: string,
    targetVocab: string,
    targetCode: string,
  ): void => {
    const target = byVocabCode.get(`${targetVocab}\t${targetCode}`)
    if (!target) return
    const source = byVocabCode.get(`Kenelafia\t${sourceCode}`)
    maps.push({
      source_code: sourceCode,
      source_concept_id: source?.concept_id ?? 0,
      source_vocabulary_id: 'Kenelafia',
      source_code_description: clipName(sourceDesc),
      target_concept_id: target.concept_id,
      target_vocabulary_id: targetVocab,
      valid_start_date: OMOP_VALID_START,
      valid_end_date: OMOP_VALID_END,
      invalid_reason: null,
    })
  }

  for (const e of EXAM_CATALOG) {
    if (e.loinc) push(e.code, e.frLabel, 'LOINC', e.loinc)
  }
  for (const v of VACCINE_CATALOG) {
    if (v.cvx) push(v.code, v.label, 'CVX', v.cvx)
  }
  return maps
}

export function omopVocabularySeed(): {
  vocabularies: readonly OmopVocabularyRow[]
  domains: readonly OmopDomainRow[]
  conceptClasses: readonly OmopConceptClassRow[]
  concepts: OmopConceptRow[]
  maps: OmopSourceToConceptMapRow[]
} {
  const concepts = buildOmopConcepts()
  return {
    vocabularies: OMOP_VOCABULARIES,
    domains: OMOP_DOMAINS,
    conceptClasses: OMOP_CONCEPT_CLASSES,
    concepts,
    maps: buildSourceToConceptMap(concepts),
  }
}
