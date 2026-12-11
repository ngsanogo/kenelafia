import { CODE_SYSTEM, EXTERNAL_SYSTEM, EXTENSION, IG_VERSION } from '@kenelafia/domain/fhir/namespace'
import { csvField } from '@/core/csv'

/**
 * De-identification + serialization of a research cohort export (spec §5.4/§5.6). Absolute rule: no
 * identifying data — only non-nominative fields (pseudonym, generalized demographics, coded
 * diagnoses). Age→band, geography→region, and k-anonymity reduce re-identification risk. CSV +
 * de-identified FHIR Bundle.
 */

/**
 * One coded diagnosis: its local answer code, and the ICD-10 code of the operator's coding pack
 * when there is one and the disclosure barrier lets it out.
 */
export interface ResearchDiagnosis {
  code: string
  icd10?: string
}

/** Already non-nominative (pseudonym replaced identity upstream). */
export interface ExportInput {
  pseudonym: string
  ageYears?: number
  gender?: string
  /** Region only — never village/commune/address. */
  region?: string
  /** `ongoing` | `past` | `none`. */
  pregnancyStatus?: string
  diagnoses: ResearchDiagnosis[]
  /** Local allergen codes (source vocabulary, not gated). */
  allergenCodes?: string[]
  /** Local coded history (source vocabulary). */
  historyCodes?: string[]
}

/** Generalized export row (no direct identifier). */
export interface ExportRow {
  pseudonym: string
  ageBand: string
  gender: string
  region: string
  pregnancyStatus: string
  diagnoses: ResearchDiagnosis[]
  allergenCodes: string[]
  historyCodes: string[]
}

/** Default k-anonymity threshold (k = 5 for external exports). */
export const DEFAULT_K = 5

const AGE_BAND_WIDTH = 5
const AGE_CAP = 85

/** Age → 5-year band (`20-24`), capped at `85+`. Missing/invalid → `inconnu`. */
export function ageBand(age?: number): string {
  if (age == null || !Number.isFinite(age) || age < 0) return 'inconnu'
  if (age >= AGE_CAP) return `${AGE_CAP}+`
  const lo = Math.floor(age / AGE_BAND_WIDTH) * AGE_BAND_WIDTH
  return `${lo}-${lo + AGE_BAND_WIDTH - 1}`
}

export function toExportRow(input: ExportInput): ExportRow {
  return {
    pseudonym: input.pseudonym,
    ageBand: ageBand(input.ageYears),
    gender: input.gender ?? '',
    region: input.region ?? '',
    pregnancyStatus: input.pregnancyStatus ?? '',
    diagnoses: input.diagnoses.map((d) => ({ ...d })),
    allergenCodes: [...(input.allergenCodes ?? [])],
    historyCodes: [...(input.historyCodes ?? [])],
  }
}

/** Quasi-identifier for k-anonymity: age × gender × region. */
function qiKey(r: ExportRow): string {
  return `${r.ageBand}|${r.gender}|${r.region}`
}

export interface KAnonymityResult {
  kept: ExportRow[]
  suppressed: number
  k: number
  /** Smallest QI class size before suppression (diagnostic). */
  minClassSize: number
}

/**
 * k-anonymity by suppression: drop rows whose QI class (age×gender×region) has fewer than `k`
 * individuals. `k = 1` suppresses nothing.
 */
export function kAnonymize(rows: ExportRow[], k: number): KAnonymityResult {
  const classes = new Map<string, ExportRow[]>()
  for (const r of rows) {
    const key = qiKey(r)
    const arr = classes.get(key)
    if (arr) arr.push(r)
    else classes.set(key, [r])
  }
  const kept: ExportRow[] = []
  let minClassSize = Infinity
  for (const arr of classes.values()) {
    minClassSize = Math.min(minClassSize, arr.length)
    if (arr.length >= k) kept.push(...arr)
  }
  return {
    kept,
    suppressed: rows.length - kept.length,
    k,
    minClassSize: Number.isFinite(minClassSize) ? minClassSize : 0,
  }
}

const CSV_COLUMNS = [
  'pseudonyme',
  'tranche_age',
  'sexe',
  'region',
  'statut_grossesse',
  'diagnostics',
  'diagnostics_cim10',
  'allergenes',
  'antecedents_codes',
] as const

export function toCsv(rows: ExportRow[]): string {
  const lines = [CSV_COLUMNS.join(',')]
  for (const r of rows) {
    lines.push(
      [
        r.pseudonym,
        r.ageBand,
        r.gender,
        r.region,
        r.pregnancyStatus,
        r.diagnoses.map((d) => d.code).join(';'),
        r.diagnoses.flatMap((d) => (d.icd10 ? [d.icd10] : [])).join(';'),
        r.allergenCodes.join(';'),
        r.historyCodes.join(';'),
      ]
        .map(csvField)
        .join(','),
    )
  }
  return lines.join('\n') + '\n'
}

interface DeidResource {
  resourceType: string
  [k: string]: unknown
}
export interface DeidBundle {
  resourceType: 'Bundle'
  type: 'collection'
  meta: { profile: string[] }
  entry: { resource: DeidResource }[]
}

/** FHIR social-history Observation category. */
const OBSERVATION_CATEGORY = 'http://terminology.hl7.org/CodeSystem/observation-category'

/**
 * De-identified FHIR Bundle (de-id §5): Patient (pseudonym, gender, region, age-band extension —
 * never name/birthDate), Conditions (local code, + ICD-10 when disclosed), local AllergyIntolerance /
 * social-history Observation.
 * Codes only — no dates or free-text narrative.
 */
export function toDeidentifiedFhirBundle(rows: ExportRow[]): DeidBundle {
  const entry: { resource: DeidResource }[] = []
  for (const r of rows) {
    const subject = { reference: `Patient/${r.pseudonym}` }
    entry.push({
      resource: {
        resourceType: 'Patient',
        id: r.pseudonym,
        identifier: [{ system: `${CODE_SYSTEM.local}/research-pseudonym`, value: r.pseudonym }],
        extension: [{ url: EXTENSION.researchAgeBand, valueString: r.ageBand }],
        gender: r.gender || undefined,
        address: r.region ? [{ state: r.region }] : undefined,
      },
    })
    for (const d of r.diagnoses) {
      const coding: { system: string; code: string }[] = [{ system: CODE_SYSTEM.valueSet, code: d.code }]
      if (d.icd10) coding.push({ system: EXTERNAL_SYSTEM.icd10, code: d.icd10 })
      entry.push({ resource: { resourceType: 'Condition', subject, code: { coding } } })
    }
    for (const code of r.allergenCodes) {
      entry.push({
        resource: {
          resourceType: 'AllergyIntolerance',
          patient: subject,
          code: { coding: [{ system: CODE_SYSTEM.allergen, code }] },
        },
      })
    }
    for (const code of r.historyCodes) {
      entry.push({
        resource: {
          resourceType: 'Observation',
          status: 'final',
          category: [{ coding: [{ system: OBSERVATION_CATEGORY, code: 'social-history' }] }],
          subject,
          code: { coding: [{ system: CODE_SYSTEM.valueSet, code }] },
        },
      })
    }
  }
  return {
    resourceType: 'Bundle',
    type: 'collection',
    meta: { profile: [`${CODE_SYSTEM.local}/ig/research-cohort|${IG_VERSION}`] },
    entry,
  }
}
