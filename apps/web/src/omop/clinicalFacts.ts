import type {
  AllergyIntolerance,
  Observation,
  ObservationValue,
  UncodedTerm,
} from '@kenelafia/domain/entities'
import type { ValueType } from '@/core/valueType'
import { getConcept, isDiagnosisConcept } from '@/clinical/registry'
import { resolveMapping } from '@/clinical/types'
import { isConceptCodeLike, localCodeOf } from '@kenelafia/domain/coding'
import type { OmopClinicalFactInput } from '@kenelafia/omop-cdm/build'

/**
 * Projection of internal Observations to OMOP facts (measurement / observation).
 * SSOT for OMOP domain split — storage remains the internal model.
 * Fact input type lives in `@kenelafia/omop-cdm` (shared with the server export).
 */

export type { OmopClinicalFactInput }

type OmopClinicalDomain = OmopClinicalFactInput['domain']

function domainFor(valueType: ValueType): OmopClinicalDomain {
  return valueType === 'quantity' || valueType === 'integer' ? 'measurement' : 'observation'
}

/**
 * Projects ONE scalar value (measure, boolean, or code) into 0..n OMOP facts. Returns an array because
 * a CODED concept with MULTIPLE answers (`valueType:'code'` + `value: string[]`, e.g. history, danger
 * signs, risk factors) must become ONE OMOP observation PER selected code — otherwise `String(['a','b'])`
 * would produce joined string "a,b", destroying coded structure in the research warehouse (the RWE
 * differentiator). Each code exits with the concept in `observation_source_value` and the answer code
 * in `value_as_string` (traceable, de-duplicated by sortId).
 */
function scalarFacts(
  obs: Observation,
  conceptCode: string,
  valueType: ValueType,
  value: ObservationValue,
  unitCode?: string,
): OmopClinicalFactInput[] {
  const concept = getConcept(conceptCode)
  if (!concept || concept.computed) return []
  const domain = domainFor(valueType)
  // `source_code` keeps whatever LOINC the pack declares, verified or not: emitting only `same-as`
  // mappings would today blank every `source_code` in the export, since the whole pack is still
  // legacy shorthand. The relationship is recorded and counted (`unverifiedMappings()`); tightening
  // this is a separate call.
  const sourceCode = resolveMapping(concept.coding?.loinc)?.code ?? conceptCode
  const unit = unitCode ?? concept.unitCode ?? null
  const base = {
    startDate: obs.effectiveDateTime.slice(0, 10),
    conceptCode,
    domain,
    unitSource: domain === 'measurement' ? unit : null,
    sourceCode,
    encounterId: obs.encounterId,
  }
  if (domain === 'measurement') {
    if (typeof value !== 'number') return []
    return [{ ...base, sourceId: obs.id, valueAsNumber: value, valueAsString: null }]
  }
  if (valueType === 'boolean') {
    return [{ ...base, sourceId: obs.id, valueAsNumber: null, valueAsString: value ? 'true' : 'false' }]
  }
  if (valueType === 'code') {
    // Simple OR multiple answer: one fact per retained code. `sourceId` includes the code →
    // deterministic sort (cf. `buildCdmExport`) and no collision between codes of one observation.
    const codes = Array.isArray(value) ? value : [value]
    return codes
      .filter((c): c is string => typeof c === 'string' && c.length > 0)
      .map((c) => ({ ...base, sourceId: `${obs.id}#${c}`, valueAsNumber: null, valueAsString: c }))
  }
  // Security §5 (de-identification): we NEVER export a free-text value (clinical narrative
  // = PHI: name, village, phone…) nor a date-value (`dateTime`). A date-value would leak an
  // unshifted real date and, compared to `observation_date` (shifted from the same event), reveal
  // the patient's secret shift → undoing ALL date-shift. Only facts
  // numeric / boolean / coded (controlled vocabulary) exit.
  return []
}

/** Exportable clinical observations (excluding coded diagnoses, error / draft / superseded). */
export function exportableClinicalObservations(observations: Observation[]): Observation[] {
  const supersededIds = new Set(observations.filter((o) => o.supersedes).map((o) => o.supersedes!))
  return observations.filter(
    (o) =>
      !isDiagnosisConcept(o.conceptCode) &&
      o.status !== 'entered-in-error' &&
      o.status !== 'preliminary' &&
      o.effectiveDateTime &&
      !supersededIds.has(o.id),
  )
}

/** Projects internal Observations to OMOP facts (expanded components, e.g. BP). */
export function projectClinicalFacts(observations: Observation[]): OmopClinicalFactInput[] {
  const facts: OmopClinicalFactInput[] = []
  for (const obs of exportableClinicalObservations(observations)) {
    if (obs.components?.length) {
      for (const c of obs.components) {
        const code = localCodeOf(c.code)
        if (!code) continue
        facts.push(...scalarFacts(obs, code, c.valueType, c.value, c.unitCode))
      }
      continue
    }
    if (obs.value === undefined) continue
    facts.push(...scalarFacts(obs, obs.conceptCode, obs.valueType, obs.value, obs.unitCode))
  }
  return facts
}

/**
 * Allergy observation namespace in the warehouse: `observation_source_value` carries
 * "ALLERGY|<allergen code>", unambiguously distinguishing an allergy from another coded fact and
 * letting warehouse ETL resolve the standard "Allergy to <substance>" concept.
 */
export const ALLERGY_OBSERVATION_PREFIX = 'ALLERGY'

const FULL_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * OMOP event date for an allergy (SSOT shared by projection and observation period): onset (`onsetDate`)
 * IF it is a valid COMPLETE date, else collection date (`recordedAt`, always a complete timestamp). Thus
 * an allergy is NEVER excluded because of a partial ("2020") or missing onset date — we fall back to a
 * safe, shiftable date.
 */
export function allergyEventDate(a: AllergyIntolerance): string {
  const onset = a.onsetDate?.slice(0, 10)
  return onset && FULL_DATE.test(onset) ? onset : a.recordedAt.slice(0, 10)
}

/**
 * Projects structured allergies (`AllergyIntolerance`) into OMOP `observation` facts — one
 * observation per allergen — so source coding reaches the research warehouse (RWE differentiator).
 * SECURITY §5 (de-identification): ONLY the CODED allergen and clinical status (controlled
 * vocabulary) exit. FREE narrative (`reaction`, `notes`, `allergenLabel`) is NEVER exported — potential
 * PHI (same rule as `scalarFacts` for text values). Date (via {@link allergyEventDate}) is shifted like
 * any other event by the caller (build.ts).
 *
 * Excludes REFUTED allergies (`verificationStatus:'refuted'` — clinically ruled out, not a fact).
 * Criticality / category / reaction severity (coded enums, non-identifying) are deferred enrichment
 * this first pass carries the essential signal "patient allergic to S, status X".
 */
export function projectAllergyFacts(allergies: AllergyIntolerance[]): OmopClinicalFactInput[] {
  const facts: OmopClinicalFactInput[] = []
  for (const a of allergies) {
    if (a.verificationStatus === 'refuted') continue
    const sourceValue = `${ALLERGY_OBSERVATION_PREFIX}|${a.allergenCode}`
    facts.push({
      sourceId: `allergy:${a.id}`,
      startDate: allergyEventDate(a),
      conceptCode: sourceValue,
      domain: 'observation',
      valueAsNumber: null,
      valueAsString: a.clinicalStatus,
      unitSource: null,
      sourceCode: sourceValue,
      encounterId: a.encounterId,
    })
  }
  return facts
}

/** Tally of the coding queue by state — see {@link countUncodedTerms}. */
export interface UncodedTermCounts {
  proposed: number
  mapped: number
  rejected: number
}

/**
 * Counts uncoded terms by state. A `proposed` or `rejected` term is not exported, but it is kept and
 * COUNTED, never silently null: the term-coding queue in Settings shows how many uncoded facts are
 * waiting or were dismissed (`uncodedTermCounts`), so a term the export leaves out always leaves a
 * trace.
 */
export function countUncodedTerms(terms: UncodedTerm[]): UncodedTermCounts {
  const counts: UncodedTermCounts = { proposed: 0, mapped: 0, rejected: 0 }
  for (const t of terms) {
    if (t.del) continue
    counts[t.state] += 1
  }
  return counts
}

/**
 * Projects MAPPED uncoded terms into OMOP facts — how a term the pack could not code reaches the
 * research export.
 *
 * A term in any other state (`proposed`, `rejected`) yields NO fact: it is preserved and counted
 * ({@link countUncodedTerms}), never exported. Only `assignedCode` — a controlled code — ever
 * leaves; `typedText`/`retainedLabel` (free text, potential PHI) never reach a fact field, so the
 * de-identification invariant holds. The code is re-checked with {@link isConceptCodeLike}:
 * the map boundary already refuses a non-code value, but the export defends in depth so nothing
 * free-text can cross whatever wrote the row.
 *
 * `exportableObsIds` gates on the SOURCE observation. A term whose observation was superseded (a
 * corrected diagnosis) or retracted (`entered-in-error`) is dropped, so a re-worded diagnosis is
 * never double-counted — the caller passes the same exportable-observation set the clinical
 * projection uses ({@link exportableClinicalObservations}), which is also what widened the
 * observation period, so period and fact cannot diverge.
 */
export function projectUncodedTermFacts(
  terms: UncodedTerm[],
  exportableObsIds: ReadonlySet<string>,
): OmopClinicalFactInput[] {
  const facts: OmopClinicalFactInput[] = []
  for (const t of terms) {
    if (t.del) continue
    if (t.state !== 'mapped') continue
    if (!exportableObsIds.has(t.obsId)) continue
    const code = t.assignedCode
    if (!code || !isConceptCodeLike(code)) continue
    facts.push({
      sourceId: `uncoded-term:${t.id}`,
      startDate: t.effectiveDateTime.slice(0, 10),
      conceptCode: code,
      domain: 'observation',
      valueAsNumber: null,
      valueAsString: code,
      unitSource: null,
      sourceCode: code,
      encounterId: t.encounterId,
    })
  }
  return facts
}
