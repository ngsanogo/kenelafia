import {
  CONCEPTS,
  VALUE_SETS,
  THRESHOLDS,
  SCHEDULE_FANC4,
  SCHEDULE_WHO8,
  CPN_CONTENT_VERSION,
} from './cpnContent'
import { MALARIA_CONCEPTS, MALARIA_VALUE_SETS, MALARIA_CONTENT_VERSION } from './malariaContent'
import { NUMERIC_BOUNDS } from './plausibility'
import { thresholdProblems } from './thresholdIntegrity'
import { CODED_RULE_DESCRIPTORS, COMPOSITE_ALERT_PARAMS, DIPSTICK_ORDER } from './alerts'
import { FIXED_CARE_MILESTONES } from './careCalendar'
import { DOSE_SCHEDULES, validateDoseSchedules } from './doseSchedule'
import { VITALS_CONCEPTS } from './vitalsContent'
import { EXAM_CONCEPTS } from './examsContent'
import { GENERAL_CONCEPTS, GENERAL_VALUE_SETS } from './generalContent'
import { PEDIATRIE_CONCEPTS, PEDIATRIE_VALUE_SETS } from './pediatricsContent'
import { DIAGNOSIS_CONCEPTS, DIAGNOSIS_VALUE_SETS } from './diagnosisContent'
import {
  GENERAL_DIAGNOSIS_CONCEPTS,
  GENERAL_DIAGNOSIS_VALUE_SETS,
  GENERAL_DIAGNOSIS_CONTENT_VERSION,
} from './diagnosisCatalogGeneral'
import { HISTORY_CONCEPTS, HISTORY_VALUE_SETS } from './historyCatalog'
import { ALLERGEN_CATALOG } from '@kenelafia/domain/reference/allergyCatalog'
import {
  POSOLOGY_CATALOG,
  ADULT_DOSING_MIN_WEIGHT_KG,
} from '@kenelafia/domain/reference/posologyCatalog'
import { PREGNANCY_CONTRAINDICATIONS } from '@kenelafia/domain/reference/pregnancyContraindications'
import { DRUG_INTERACTIONS } from '@kenelafia/domain/reference/drugInteractions'
import { PARTOGRAM_CONCEPTS, PARTOGRAM_VALUE_SETS } from './partogramContent'
import { MEDICATION_CATALOG } from '@kenelafia/domain/prescriptionCatalog'
import { loincDisplayName } from '@kenelafia/domain/reference/loincNames'
import type { FormItem } from '@kenelafia/domain/forms'
import { PROGRAM_CATALOG } from './catalog'
import {
  VACCINE_CATALOG,
  CHILD_IMMUNIZATION_SCHEDULE,
  IMMUNIZATION_SCHEDULES,
  validateImmunizationSchedules,
} from '@kenelafia/domain/reference/vaccineCatalog'
import {
  WFA_BOYS_LMS,
  WFA_GIRLS_LMS,
  LHFA_BOYS_LMS,
  LHFA_GIRLS_LMS,
  WFL_BOYS_LMS,
  WFL_GIRLS_LMS,
  BMFA_BOYS_LMS,
  BMFA_GIRLS_LMS,
  HCFA_BOYS_LMS,
  HCFA_GIRLS_LMS,
} from '@kenelafia/domain/growth'
import type { AnswerDef, ConceptDef, ConceptMapping, ThresholdDef, ValueSetDef } from './types'
import { resolveMapping } from './types'
import { localConcept, type CodeableConcept, type Coding } from '@kenelafia/domain/coding'
import { EXTERNAL_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import { UnknownConceptError } from '@kenelafia/domain/errors'
import { conceptLabel, conceptNameProblems, conceptNames } from './conceptNames'
import { applyCodingPack, codingPackProblems } from './codingPack'
import codingPack from './coding-pack.json'

/**
 * Clinical content registry — CPN + adjoining programs (malaria, etc.).
 * SINGLE access point to the concept dictionary.
 */

const ALL_CONCEPTS = assertUniqueConcepts([
  ...CONCEPTS,
  ...VITALS_CONCEPTS,
  ...EXAM_CONCEPTS,
  ...MALARIA_CONCEPTS,
  ...GENERAL_CONCEPTS,
  ...PEDIATRIE_CONCEPTS,
  ...DIAGNOSIS_CONCEPTS,
  ...GENERAL_DIAGNOSIS_CONCEPTS,
  ...HISTORY_CONCEPTS,
  ...PARTOGRAM_CONCEPTS,
])
/** The value sets as the catalogues write them: no ICD-10 code on any answer. */
const CATALOGUE_VALUE_SETS = [
  ...VALUE_SETS,
  ...MALARIA_VALUE_SETS,
  ...GENERAL_VALUE_SETS,
  ...PEDIATRIE_VALUE_SETS,
  ...DIAGNOSIS_VALUE_SETS,
  ...GENERAL_DIAGNOSIS_VALUE_SETS,
  ...HISTORY_VALUE_SETS,
  ...PARTOGRAM_VALUE_SETS,
]
/** Value sets a coded-diagnosis concept answers from — the only ones the coding pack annotates. */
const DIAGNOSIS_VALUE_SET_IDS: ReadonlySet<string> = new Set(
  ALL_CONCEPTS.flatMap((c) => (c.isDiagnosis && c.answerSet ? [c.answerSet] : [])),
)
/**
 * The value sets everything reads, with the operator's ICD-10 codes (`coding-pack.json`) on the
 * diagnosis answers. Applied here, once, so `contentPackSource()` signs them and no reader needs to
 * know the pack exists.
 */
const ALL_VALUE_SETS = applyCodingPack(CATALOGUE_VALUE_SETS, codingPack, DIAGNOSIS_VALUE_SET_IDS)

/**
 * REFUSES a concept code declared twice, instead of silently keeping the first: a concept code is
 * an Observation's identity, so two definitions would mean two meanings for the same stored data.
 */
function assertUniqueConcepts(list: ConceptDef[]): ConceptDef[] {
  const seen = new Set<string>()
  const duplicates: string[] = []
  for (const c of list) {
    if (seen.has(c.code)) duplicates.push(c.code)
    seen.add(c.code)
  }
  if (duplicates.length > 0) {
    throw new Error(
      `Clinical concepts declared twice: ${duplicates.join(', ')}. ` +
        `A concept code must be defined ONCE (SSOT) — the second definition would be ignored in silence.`,
    )
  }
  return list
}

const CONCEPT_BY_CODE = new Map<string, ConceptDef>(ALL_CONCEPTS.map((c) => [c.code, c]))
const VALUE_SET_BY_ID = new Map<string, ValueSetDef>(ALL_VALUE_SETS.map((v) => [v.id, v]))
const THRESHOLDS_BY_CODE = new Map<string, ThresholdDef[]>()
for (const t of THRESHOLDS) {
  const arr = THRESHOLDS_BY_CODE.get(t.conceptCode) ?? []
  arr.push(t)
  THRESHOLDS_BY_CODE.set(t.conceptCode, arr)
}

export function getConcept(code: string): ConceptDef | undefined {
  return CONCEPT_BY_CODE.get(code)
}
export function getValueSet(id: string): ValueSetDef | undefined {
  return VALUE_SET_BY_ID.get(id)
}
export function thresholdsFor(conceptCode: string): ThresholdDef[] {
  return THRESHOLDS_BY_CODE.get(conceptCode) ?? []
}
export { CONCEPTS }

/**
 * DETERMINISTIC projection of the embedded clinical DATA — the input to the pack's cryptographic
 * signature. Gathers all the VALUES/DATA that drive a care decision: concepts, coded value sets,
 * numeric alert thresholds (`thresholds`) and plausibility bounds (`numericBounds`, including the
 * confirm-gated fetal heart rate bound), coded-rule descriptors (severity + messageKey),
 * composite-rule values (pre-eclampsia, BMI, age…), dipstick order, calendar milestones, versions.
 * Changing any of these changes the fingerprint and requires `pnpm content:sign`.
 *
 * This pack signs the **data**, not the **structure of the executable predicates** (the body of
 * the `triggered` functions in `CODED_RULES` and the layout of the composite comparisons in
 * `alerts.ts`): that logic is application code, and its integrity comes from the signed app
 * bundle, not the content pack (⛔ clinical validation).
 */
export function contentPackSource() {
  return {
    versions: {
      cpn: CPN_CONTENT_VERSION,
      malaria: MALARIA_CONTENT_VERSION,
      diagnosisGeneral: GENERAL_DIAGNOSIS_CONTENT_VERSION,
    } as Record<string, string>,
    concepts: ALL_CONCEPTS,
    valueSets: ALL_VALUE_SETS,
    thresholds: THRESHOLDS,
    schedules: { fanc4: SCHEDULE_FANC4, who8: SCHEDULE_WHO8 },
    /**
     * Prevention-scheme dose INTERVALS: VAT, TPI-SP, iron-folate, deworming. Signed for the same
     * reason as the visit calendar and the pathway ladder — "TPI-SP 2 is due ≥ 4 weeks after
     * TPI-SP 1" and "VAT protects after 2 doses" are clinical assertions, so an edit must change
     * the fingerprint and a clinician's correction must be a re-signature. Every field that drives
     * the due date is projected; `frLabel` and `source` are display/provenance and are left out,
     * as for the allergen table. ⛔ §7 DRAFT.
     */
    doseSchedules: DOSE_SCHEDULES.map((r) => ({
      conceptCode: r.conceptCode,
      kind: r.kind,
      steps: r.steps
        ? r.steps.map((s) => ({
            code: s.code,
            rank: s.rank,
            minWeeksSincePrevious: s.minWeeksSincePrevious ?? null,
          }))
        : null,
      repeatEveryWeeks: r.repeatEveryWeeks ?? null,
      requiredMin: r.requiredMin,
    })),
    numericBounds: NUMERIC_BOUNDS,
    codedRuleDescriptors: CODED_RULE_DESCRIPTORS,
    compositeAlertParams: COMPOSITE_ALERT_PARAMS,
    dipstickOrder: DIPSTICK_ORDER,
    fixedMilestones: FIXED_CARE_MILESTONES,
    /**
     * Medication-allergy cross-check table, projected here (not left as plain code) because
     * "allergic to sulfonamides contraindicates sulfadoxine-pyrimethamine" is a clinical assertion
     * like a threshold: a clinician's correction ships as a re-signature, not an application
     * release. Only the matching fields are projected — `frLabel` and `keywords` are display/search
     * aids that must not force a re-signature on a typo fix.
     */
    medicationAllergyMatching: ALLERGEN_CATALOG.filter(
      (a) => (a.classes?.length ?? 0) > 0 || (a.dciTokens?.length ?? 0) > 0,
    ).map((a) => ({ code: a.code, classes: a.classes ?? [], dciTokens: a.dciTokens ?? [] })),
    /**
     * Reference dose/weight/age bounds, projected for the same reason as the allergy table above:
     * "amoxicillin is 20–90 mg/kg/day" is a clinical assertion, so a changed bound must change the
     * fingerprint and a clinician's correction must be a re-signature. The whole `PosologyDef` is
     * signed — every field drives a care decision, none is mere display.
     */
    posologyBounds: POSOLOGY_CATALOG.map((p) => ({
      code: p.code,
      mgPerUnit: p.mgPerUnit,
      mgPerKgPerDay: p.mgPerKgPerDay ?? null,
      adultMaxMgPerDay: p.adultMaxMgPerDay ?? null,
      minAgeYears: p.minAgeYears ?? null,
    })),
    /**
     * The weight at which the paediatric mg/kg window gives way to the adult ceiling — a dosing-model
     * parameter, and a clinical assertion like the bounds themselves: raising it opposes more adults on
     * standard doses, lowering it lets an under-weight patient escape the per-kg check. Signed so the
     * choice is tamper-evident and a clinician tunes it by re-signature.
     */
    adultDosingMinWeightKg: ADULT_DOSING_MIN_WEIGHT_KG,
    /**
     * Pregnancy contraindications by drug family and trimester, signed for the same reason: "NSAIDs
     * are contraindicated in the third trimester" is a clinical assertion, and so is the deliberate
     * absence of a rule on sulfadoxine-pyrimethamine (IPTp is recommended). The families,
     * trimesters and severity all drive a care decision and are covered; `frLabel` is display and
     * is left out, as for the allergen table.
     */
    pregnancyContraindications: PREGNANCY_CONTRAINDICATIONS.map((c) => ({
      code: c.code,
      classes: c.classes,
      trimesters: c.trimesters,
      severity: c.severity,
    })),
    /**
     * Drug–drug interaction rules, signed for the same reason: "two NSAIDs carry an additive
     * bleeding risk" is a clinical assertion, and so is each drug family and severity. Only the
     * matching fields drive the decision; the display `frLabel` is left out, as elsewhere.
     */
    drugInteractions: DRUG_INTERACTIONS.map((r) => ({
      code: r.code,
      classesA: r.classesA,
      classesB: r.classesB,
      severity: r.severity,
    })),
    /**
     * The medication catalog's SAFETY JOIN KEY — the other half of every family-based barrier. The
     * rule tables above name drug families; a prescribed line carries none of its own, so the
     * allergy-class, pregnancy and interaction checks resolve them through
     * `getMedication(code).classes`, and the duplicate-ingredient / INN paths through `dci`. This
     * mapping must be signed too: a signed rule whose join key is mutable is not signed. Only the
     * fields that drive a match are projected — `classes` and `dci`; `form`, `strength` and the
     * display `category` change no care decision. A medicine placed in no family list is projected
     * as `null`, itself a signed assertion (matched by INN only), distinct from the empty list of
     * a medicine that belongs to none of the families.
     */
    medicationSafetyCoding: MEDICATION_CATALOG.map((m) => ({
      code: m.code,
      classes: m.classes ?? null,
      dci: m.dci,
    })),
    /**
     * EPI vaccine catalog + child schedule, in the signed perimeter because the due dates shown to
     * clinicians are a clinical assertion. Growth-standard tables share this perimeter; they ship
     * empty since the copyrighted reference numbers are not shipped, and filling a slot is a
     * re-signature.
     */
    immunization: {
      vaccines: VACCINE_CATALOG.map((v) => ({ ...v })),
      // Both shapes are signed. `childSchedule` is the generic calendar's lines, kept as its own
      // key so the hash of an existing pack keeps meaning what it meant; `schedules` is the
      // versioned form, where a national calendar arrives with its country and year.
      // The two cannot disagree — the second derives the first.
      childSchedule: CHILD_IMMUNIZATION_SCHEDULE.map((s) => ({ ...s })),
      schedules: IMMUNIZATION_SCHEDULES.map((s) => ({
        ...s,
        entries: s.entries.map((e) => ({ ...e })),
      })),
    },
    growthStandards: {
      weightForAgeBoys: WFA_BOYS_LMS.map((p) => ({ ...p })),
      weightForAgeGirls: WFA_GIRLS_LMS.map((p) => ({ ...p })),
      lengthForAgeBoys: LHFA_BOYS_LMS.map((p) => ({ ...p })),
      lengthForAgeGirls: LHFA_GIRLS_LMS.map((p) => ({ ...p })),
      weightForLengthBoys: WFL_BOYS_LMS.map((p) => ({ ...p })),
      weightForLengthGirls: WFL_GIRLS_LMS.map((p) => ({ ...p })),
      bmiForAgeBoys: BMFA_BOYS_LMS.map((p) => ({ ...p })),
      bmiForAgeGirls: BMFA_GIRLS_LMS.map((p) => ({ ...p })),
      headCircumferenceForAgeBoys: HCFA_BOYS_LMS.map((p) => ({ ...p })),
      headCircumferenceForAgeGirls: HCFA_GIRLS_LMS.map((p) => ({ ...p })),
    },
    /**
     * Program pathways — the care-decision half of the PROGRAM CATALOG. Everything that drives the
     * pathway is projected:
     *  - workflow structure (state codes, initial/terminal flags) — what states exist and where a
     *    pathway may end;
     *  - transition rules in full — trigger, watched concept/answer, target state, `fromStates`
     *    (the ladder-monotonicity guard) and `afterDays` (a numeric clinical threshold);
     *  - the pregnancy-eligibility gate and the form binding (code + frozen version) plus the
     *    form's semantic skeleton: linkId/concept/scope/required and the enableWhen /
     *    calculatedExpression clinical arithmetic (gestational age, BMI).
     * Display fields (`frLabel`, `frDescription`, `specialty`, item `text`/`help`, widget hints,
     * prefill/graphable ergonomics) are excluded per the allergen-table pattern — a label typo
     * must not force a re-signature. `defaultEnabled` is excluded as site-operational seeding, not
     * a clinical assertion.
     */
    programs: PROGRAM_CATALOG.map((p) => ({
      id: p.id,
      requiresPregnancy: p.requiresPregnancy ?? false,
      // Who it is offered to (sex, age window) is a clinical assertion like the pregnancy gate.
      eligibility: p.eligibility ? { ...p.eligibility } : null,
      form: {
        code: p.form.code,
        version: p.form.version,
        items: projectFormItems(p.form.items),
      },
      workflows: (p.workflows ?? []).map((w) => ({
        code: w.code,
        states: w.states.map((s) => ({
          code: s.code,
          initial: s.initial ?? false,
          terminal: s.terminal ?? false,
        })),
      })),
      transitionRules: (p.transitionRules ?? []).map((r) => ({
        code: r.code,
        trigger: r.trigger,
        workflowCode: r.workflowCode,
        toState: r.toState,
        fromStates: r.fromStates ? [...r.fromStates] : null,
        whenConcept: r.trigger === 'coded-answer' ? r.whenConcept : null,
        whenValue: r.trigger === 'coded-answer' ? r.whenValue : null,
        afterDays: r.trigger === 'inactivity' ? r.afterDays : null,
      })),
    })),
  }
}

/**
 * Semantic skeleton of a form item tree — the halves of a `FormItem` that change what is captured
 * or derived, with the display halves left out (see the `programs` projection note above).
 * Optionals are normalised (`?? null` / `?? false` / default scope) so an author writing the
 * explicit default does not change the fingerprint.
 */
function projectFormItems(items: readonly FormItem[]): unknown[] {
  return items.map((i) => ({
    linkId: i.linkId,
    type: i.type,
    conceptCode: i.conceptCode ?? null,
    scope: i.scope ?? 'response',
    required: i.required ?? false,
    readOnly: i.readOnly ?? false,
    enableWhen: i.enableWhen ?? null,
    calculatedExpression: i.calculatedExpression ?? null,
    items: i.items ? projectFormItems(i.items) : null,
  }))
}
/** "Header" version of the pack (CPN, the main program) — displayed and traced on alerts. */
export const CONTENT_HEADLINE_VERSION = CPN_CONTENT_VERSION

/** Full definition of a coded answer (label + optional standard codes). */
export function getAnswer(valueSetId: string, code: string): AnswerDef | undefined {
  return getValueSet(valueSetId)?.answers.find((a) => a.code === code)
}

/**
 * SSOT: is this concept a coded diagnosis? Every diagnosis-aware pipeline stage (OMOP
 * `condition_occurrence`, cohort selection, exclusion from measurement/observation facts) keys off
 * this predicate — never a hard-coded concept code — so new diagnosis catalogs light up everywhere.
 */
export function isDiagnosisConcept(conceptCode: string): boolean {
  return getConcept(conceptCode)?.isDiagnosis === true
}

/** All coded-diagnosis concept codes (obstetric, general…). SSOT for the patient problem list. */
export function diagnosisConceptCodes(): string[] {
  return ALL_CONCEPTS.filter((c) => c.isDiagnosis).map((c) => c.code)
}

/** All structured-history concept codes (multi-select ATCD…). SSOT for the patient history projection. */
export function historyConceptCodes(): string[] {
  return ALL_CONCEPTS.filter((c) => c.isHistory).map((c) => c.code)
}

export function historyFamilyOf(conceptCode: string): ConceptDef['historyFamily'] | undefined {
  return getConcept(conceptCode)?.historyFamily
}

/**
 * Every selectable diagnosis answer across ALL diagnosis catalogs (obstetric + general…), deduplicated
 * by local answer code. SSOT for cohort criteria UI, where a criterion is an answer code and matches
 * it in whichever catalog recorded it.
 */
export function allDiagnosisAnswers(): AnswerDef[] {
  const out: AnswerDef[] = []
  const seen = new Set<string>()
  for (const { answer } of allDiagnosisPicks()) {
    if (seen.has(answer.code)) continue
    seen.add(answer.code)
    out.push(answer)
  }
  return out
}

/**
 * Every selectable diagnosis with the concept that owns it — SSOT for recording a curated
 * `Condition` (needs both `conceptCode` and the local answer code). Deduplicated on the PAIR
 * concept + answer code, not on the answer code alone: two catalogs may share a local code for two
 * different diagnoses. ⛔ §7.1 — the coding of each pair is on the clinician sheet.
 */
export function allDiagnosisPicks(): { conceptCode: string; answer: AnswerDef }[] {
  const out: { conceptCode: string; answer: AnswerDef }[] = []
  for (const conceptCode of diagnosisConceptCodes()) {
    const answerSet = getConcept(conceptCode)?.answerSet
    if (!answerSet) continue
    const seen = new Set<string>()
    for (const a of getValueSet(answerSet)?.answers ?? []) {
      if (seen.has(a.code)) continue
      seen.add(a.code)
      out.push({ conceptCode, answer: a })
    }
  }
  return out
}

/**
 * Every selectable coded-history answer across ALL history concepts (medical / surgical / family /
 * habitus / obstetric risk factors…), deduplicated by local answer code. SSOT for the cohort
 * criteria UI — mirror of {@link allDiagnosisAnswers}. Codes are namespaced (`DIABETE` vs `DIABETE_FAM`)
 * so a criterion like "family history of diabetes" is unambiguous.
 */
export function allHistoryAnswers(): AnswerDef[] {
  const out: AnswerDef[] = []
  const seen = new Set<string>()
  for (const conceptCode of historyConceptCodes()) {
    const answerSet = getConcept(conceptCode)?.answerSet
    if (!answerSet) continue
    for (const a of getValueSet(answerSet)?.answers ?? []) {
      if (seen.has(a.code)) continue
      seen.add(a.code)
      out.push(a)
    }
  }
  return out
}

/**
 * ICD-10 code of a coded-diagnosis value, resolved through the concept's OWN answer set. SSOT for the
 * FHIR/OMOP/SNIS boundary: works for ANY diagnosis catalog (obstetric, general…) without hard-coding
 * a value set id. Undefined unless the operator's coding pack supplies a code for that answer — the
 * shipped state, where the local answer code is all a diagnosis carries.
 */
export function diagnosisIcd10(conceptCode: string, valueCode: string): string | undefined {
  const answerSet = getConcept(conceptCode)?.answerSet
  return answerSet ? getAnswer(answerSet, valueCode)?.icd10 : undefined
}

/**
 * Whether any diagnosis answer carries an ICD-10 code, i.e. the operator filled the coding pack.
 * What counts by ICD-10 code (SNIS morbidity) says it cannot run rather than show an empty count.
 */
export function diagnosisCodesSupplied(): boolean {
  return allDiagnosisPicks().some((p) => p.answer.icd10 !== undefined)
}

/**
 * Display label of a coded answer (uses `frLabel`). FOR RENDERING ONLY — screens and printed
 * documents.
 *
 * The `?? code` fallback is deliberate: an answer code can legitimately fail to resolve on a
 * workstation synced from a newer content pack, and a clinician can tell a raw code from a label.
 * It must never reach an EXPORT, where a fabricated label is indistinguishable from a real one —
 * use `getAnswer(...)?.frLabel` there and omit what does not resolve, as `fhir/resources.ts` does.
 */
export function answerLabel(valueSetId: string, code: string): string {
  const answer = getAnswer(valueSetId, code)
  return answer ? conceptLabel(answer) : code
}

/**
 * CodeableConcept of a registry concept. REFUSES an unknown code instead of inventing one:
 * nothing downstream (FHIR bundle, OMOP export, patient chart) could distinguish a guessed coding
 * from a concept genuinely defined without a LOINC code. Costs nothing on the nominal path — the
 * only production caller (`observationDraft` in `repo/clinical.ts`) resolves the concept itself
 * first.
 */
export function conceptToCodeable(code: string): CodeableConcept {
  const c = getConcept(code)
  if (!c) throw new UnknownConceptError(code)
  const extra: Coding[] = []
  // `resolveMapping` normalises the two shapes a mapping can take; emitting the code unchanged,
  // whatever its relationship, is deliberate and preserves today's FHIR output byte for byte.
  // Emitting only `same-as` would drop most external codes today, since most are still
  // `unverified`; narrowing the export is a separate decision, tracked by `unverifiedMappings()`.
  const push = (system: string, entry: string | ConceptMapping | undefined, display?: string) => {
    const m = resolveMapping(entry)
    if (m) extra.push(display ? { system, code: m.code, display } : { system, code: m.code })
  }
  // A LOINC code travels with its LOINC name (`validateContentPack` refuses a code without one).
  const loinc = resolveMapping(c.coding?.loinc)
  push(EXTERNAL_SYSTEM.loinc, c.coding?.loinc, loinc ? loincDisplayName(loinc.code) : undefined)
  // SNOMED CT is not emitted. An affiliate licence is required to ship those codes.
  return localConcept(code, conceptLabel(c), extra)
}

/** One unverified external mapping, and WHERE in the pack it sits. */
export interface UnverifiedMapping {
  /** Concept code, or `<valueSetId>/<answerCode>` when the mapping hangs off an answer. */
  owner: string
  scope: 'concept' | 'answer'
  system: string
  code: string
}

/**
 * Every external mapping in the pack that nobody has verified — the crosswalk debt, counted.
 * Counts answer-level mappings too (the ICD-10 codes an operator's coding pack puts on diagnosis
 * answers), not just concepts, since both are emitted at the FHIR/OMOP boundary once the pack is
 * approved. SNOMED CT candidates are not counted: the product does not ship SNOMED CT codes.
 */
export function unverifiedMappings(): UnverifiedMapping[] {
  const out: UnverifiedMapping[] = []
  for (const c of ALL_CONCEPTS) {
    for (const system of ['loinc', 'snomed'] as const) {
      const m = resolveMapping(c.coding?.[system])
      if (m?.relationship === 'unverified') {
        out.push({ owner: c.code, scope: 'concept', system, code: m.code })
      }
    }
  }
  for (const v of ALL_VALUE_SETS) {
    for (const a of v.answers) {
      for (const system of ['icd10', 'snomed'] as const) {
        const m = resolveMapping(a[system])
        if (m?.relationship === 'unverified') {
          out.push({ owner: `${v.id}/${a.code}`, scope: 'answer', system, code: m.code })
        }
      }
    }
  }
  return out
}

export function validateContentPack(): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const c of ALL_CONCEPTS) {
    if (seen.has(c.code)) problems.push(`Concept declared twice: ${c.code}`)
    seen.add(c.code)
    if (c.answerSet && !VALUE_SET_BY_ID.has(c.answerSet)) {
      problems.push(`Concept ${c.code} → value set not found: ${c.answerSet}`)
    }
    if (c.valueType === 'code' && !c.answerSet) {
      problems.push(`Coded concept ${c.code} has no answerSet`)
    }
    if (c.multiSelect && c.valueType !== 'code') {
      problems.push(`Concept ${c.code} is multiSelect but not coded`)
    }
    // The LOINC licence asks that a LOINC code be accompanied by its LOINC name.
    const loinc = resolveMapping(c.coding?.loinc)
    if (loinc && !loincDisplayName(loinc.code)) {
      problems.push(`Concept ${c.code} → LOINC code without its LOINC name: ${loinc.code}`)
    }
  }
  for (const t of THRESHOLDS) {
    if (!CONCEPT_BY_CODE.has(t.conceptCode)) {
      problems.push(`Threshold → concept not found: ${t.conceptCode}`)
    }
  }
  // Thresholds: `criteria` must be readable and stay inside the patient context, the severity
  // ladder must climb, and no clinical bound may sit outside a BLOCKING input range where nothing
  // could ever reach it.
  problems.push(...thresholdProblems(THRESHOLDS, NUMERIC_BOUNDS))
  // Names: a locale that resolves to the WRONG label, or to a blank, is a silent defect — two
  // `full` labels for one locale, or two `preferred` flags, make the winner declaration
  // order rather than intent.
  for (const c of ALL_CONCEPTS) {
    problems.push(...conceptNameProblems(`Concept ${c.code}`, conceptNames(c)))
  }
  const vsIds = new Set<string>()
  for (const v of ALL_VALUE_SETS) {
    if (vsIds.has(v.id)) problems.push(`Value set declared twice: ${v.id}`)
    vsIds.add(v.id)
    const answerCodes = new Set<string>()
    const groupCodes = new Set<string>()
    for (const g of v.groups ?? []) {
      if (groupCodes.has(g.code)) problems.push(`Group declared twice in ${v.id}: ${g.code}`)
      groupCodes.add(g.code)
      problems.push(...conceptNameProblems(`Group ${v.id}/${g.code}`, conceptNames(g)))
    }
    for (const a of v.answers) {
      if (answerCodes.has(a.code)) problems.push(`Answer declared twice in ${v.id}: ${a.code}`)
      answerCodes.add(a.code)
      problems.push(...conceptNameProblems(`Answer ${v.id}/${a.code}`, conceptNames(a)))
      // A group nobody declared would drop the answer into "other" while it looks filed.
      if (a.group !== undefined && !groupCodes.has(a.group)) {
        problems.push(`Answer ${v.id}/${a.code} → group not found: ${a.group}`)
      }
    }
  }
  // ICD-10 reaches an answer through the operator's coding pack only, well formed and on a
  // diagnosis answer: a malformed code would break the FHIR/OMOP export.
  problems.push(...codingPackProblems(codingPack, CATALOGUE_VALUE_SETS, DIAGNOSIS_VALUE_SET_IDS))
  // Immunization: a schedule line whose vaccine code resolves to nothing would
  // compute a due date for a vaccine that cannot be recorded — the same hollow-guarantee class
  // as an allergen with no formulary match.
  problems.push(
    ...validateImmunizationSchedules(
      IMMUNIZATION_SCHEDULES,
      new Set(VACCINE_CATALOG.map((v) => v.code)),
    ),
  )
  // Dose schedules: a step naming an answer code its value set does not carry would compute a due
  // date for a dose no one can record — the same hollow-guarantee class as an immunization line
  // naming an unknown vaccine. The answer-code sets come from the live value sets, so a rule and
  // its picker cannot drift apart unnoticed.
  problems.push(
    ...validateDoseSchedules(
      DOSE_SCHEDULES,
      new Map(
        DOSE_SCHEDULES.map((r) => {
          const concept = CONCEPT_BY_CODE.get(r.conceptCode)
          const valueSet = concept?.answerSet ? VALUE_SET_BY_ID.get(concept.answerSet) : undefined
          return [r.conceptCode, new Set((valueSet?.answers ?? []).map((a) => a.code))] as const
        }),
      ),
    ),
  )
  // Growth standards: when a table has rows, they must be strictly ordered by
  // month with usable M/S. Empty tables are the shipped state.
  for (const [label, table] of [
    ['weightForAgeBoys', WFA_BOYS_LMS],
    ['weightForAgeGirls', WFA_GIRLS_LMS],
    ['lengthForAgeBoys', LHFA_BOYS_LMS],
    ['lengthForAgeGirls', LHFA_GIRLS_LMS],
    ['bmiForAgeBoys', BMFA_BOYS_LMS],
    ['bmiForAgeGirls', BMFA_GIRLS_LMS],
    ['headCircumferenceForAgeBoys', HCFA_BOYS_LMS],
    ['headCircumferenceForAgeGirls', HCFA_GIRLS_LMS],
  ] as const) {
    let previousMonth = -1
    for (const point of table) {
      if (point.month <= previousMonth) {
        problems.push(`Growth table ${label}: months not strictly increasing at ${point.month}`)
      }
      previousMonth = point.month
      if (!(point.M > 0) || !(point.S > 0)) {
        problems.push(`Growth table ${label}: non-positive M/S at month ${point.month}`)
      }
    }
  }
  for (const [label, table] of [
    ['weightForLengthBoys', WFL_BOYS_LMS],
    ['weightForLengthGirls', WFL_GIRLS_LMS],
  ] as const) {
    let previousLength = -1
    for (const point of table) {
      if (point.lengthCm <= previousLength) {
        problems.push(`Growth table ${label}: lengths not strictly increasing at ${point.lengthCm}`)
      }
      previousLength = point.lengthCm
      if (!(point.M > 0) || !(point.S > 0)) {
        problems.push(`Growth table ${label}: non-positive M/S at length ${point.lengthCm}`)
      }
    }
  }
  return problems
}

export type { ConceptDef, ThresholdDef, ValueSetDef }
