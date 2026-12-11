import type { ValueType } from '@/core/valueType'
import type { Eligibility } from '@kenelafia/domain/programs'

/**
 * CLINICAL CONTENT types (terminology layer, distinct from UI strings — cf. i18n rule).
 * The concrete content (CPN concept dictionary, value sets, calendar, thresholds) is versioned,
 * embedded data (no runtime fetch), signed and verified at load time. All clinical content is to
 * be validated by a clinician before production.
 */

/**
 * HOW an external code relates to our local concept. The local code remains the identity.
 *
 * Recording the code alone asserts equality, and that assertion is usually wrong. A LOINC code that
 * is in fact NARROWER than our concept (ours: "fundal height"; theirs: "fundal height by tape
 * measure") exported as if it were equivalent produces a research dataset that is wrong in a way
 * nobody downstream can detect — the numbers are plausible, the mapping is not. So each external
 * code says whether it means the same thing as ours, something narrower, something broader, or
 * merely something related.
 *
 * `unverified` is the honest default for a crosswalk nobody has checked yet. It is a distinct fact
 * from `same-as`, and only one of the two is safe to export.
 */
type CodingRelationship = 'same-as' | 'narrower-than' | 'broader-than' | 'related-to' | 'unverified'

/** One external code + the relationship it holds to the local concept. */
export interface ConceptMapping {
  code: string
  relationship: CodingRelationship
  /** Who or what validated the relationship (clinician, published crosswalk). Audit trail. */
  verifiedBy?: string
  /**
   * WHERE the candidate came from, when nobody has validated it yet. Deliberately distinct from
   * {@link ConceptMapping.verifiedBy}: writing a provenance into a field named "verified by" would
   * make a machine-proposed hypothesis read as a reviewed fact — the exact confusion
   * {@link CodingRelationship} exists to prevent. Not populated from a SNOMED CT release.
   */
  provenance?: string
}

/**
 * External codes for a concept. Each system may carry either a bare string — legacy shorthand,
 * read as `unverified` — or a `ConceptMapping` stating the relationship explicitly.
 *
 * The union lets existing shorthand declarations stay valid while new and reviewed ones state
 * their relationship explicitly. `resolveMapping()` normalises both shapes so no caller has to
 * branch, and the research boundary can then refuse anything that is not `same-as`.
 */
export interface ConceptCoding {
  /** LOINC — its LOINC name is in `@kenelafia/domain/reference/loincNames`. */
  loinc?: string | ConceptMapping
  snomed?: string | ConceptMapping
}

/** Normalise either shape to a `ConceptMapping`. A bare string has never been verified. */
export function resolveMapping(entry: string | ConceptMapping | undefined): ConceptMapping | null {
  if (entry == null) return null
  return typeof entry === 'string' ? { code: entry, relationship: 'unverified' } : entry
}

/**
 * Is this mapping safe to emit as an equivalence (FHIR `Coding`, OMOP concept)?
 *
 * Only `same-as` is. Everything else — including the unverified majority — is a hypothesis, and a
 * hypothesis exported as a fact is the failure mode this type exists to prevent.
 */
export function isExportableMapping(entry: string | ConceptMapping | undefined): boolean {
  return resolveMapping(entry)?.relationship === 'same-as'
}

/**
 * WHAT a label of a concept is used for. An ABSENT role means a plain synonym — another name
 * search matches, never the one shown — which is why the field is optional rather than carrying
 * a fourth value.
 *
 * - `full` — the label shown wherever the concept is displayed in that locale. At most one per
 *   locale, so a screen never has to choose between two.
 * - `short` — the abbreviation dense views use (`HU` for `Hauteur utérine`).
 * - `search` — never displayed: a handle search matches on. Abbreviations, common misspellings.
 */
export type LabelRole = 'full' | 'short' | 'search'

/**
 * ONE label of a concept, in ONE locale. A concept has N of these; it has no name of its own.
 *
 * `locale` is a BCP 47 language subtag and is deliberately NOT the UI's `LocaleId`. The two sets
 * are different axes: the interface ships `fr` and `en`, while a clinical catalog may carry a
 * Bambara label for a deployment whose interface is French. Welding them would make "translate this
 * concept" require shipping a whole UI bundle first.
 */
export interface ConceptName {
  locale: string
  label: string
  /** Absent = synonym. */
  role?: LabelRole
  /** Preferred among the names sharing this (locale, role). At most one. */
  preferred?: boolean
}

/**
 * A clinical concept = the DURABLE key of an Observation (never a LOINC/SNOMED code as index).
 *
 * `code` is an OPAQUE IDENTITY, not a label, even though some codes read like French words
 * (`hauteur-uterine`, `gestite`). A code is persisted in every `Observation` and in every
 * `enableWhen` expression, so renaming one is a DATA MIGRATION, and displaying one to a clinician
 * puts a database key on screen. Read a label through `conceptNames.ts`; never through the code.
 */
export interface ConceptDef {
  code: string // stable scalar local code (e.g. 'hauteur-uterine')
  /**
   * SHORTHAND for `{ locale: 'fr', role: 'full' }` in {@link ConceptDef.names}.
   *
   * Kept compact deliberately, exactly as {@link ConceptCoding} keeps its bare-string form: these
   * catalogs are the surface a clinician reviews under §7, and five lines per label where one reads
   * today would cost more than the uniformity buys. French is the source clinical language, so it
   * stays first-class; every other locale goes in `names`.
   *
   * Do not read this field to display a label — `conceptLabel()` resolves locale and role, and a
   * sweep test refuses direct reads outside that module.
   */
  frLabel: string // full label
  frLabelShort: string // abbreviation (dense flowsheet headers)
  /**
   * Additional names: other locales, synonyms, search handles. The French shorthand above is
   * folded in by `conceptNames()`, so this array holds only what the shorthand cannot say.
   */
  names?: ConceptName[]
  valueType: ValueType
  unit?: string // displayed unit (French)
  unitCode?: string // UCUM (FHIR boundary)
  answerSet?: string // id of a ValueSetDef (coded concepts)
  multiSelect?: boolean // coded concept with MULTIPLE answers (e.g. danger signs) → checkboxes
  section: string // input grouping (CPN form)
  computed?: boolean // derived (DPA, gestational age, BMI) — never entered by hand
  coding?: ConceptCoding
  source?: string // provenance (audit / clinical validation)
  /**
   * DIAGNOSIS concept (SSOT). Its coded value is a diagnosis/problem → projected to FHIR Condition
   * codes and OMOP `condition_occurrence`, and EXCLUDED from `measurement`/`observation` facts.
   * All pipeline stages key off this flag via `registry.isDiagnosisConcept` — never a hard-coded code.
   */
  isDiagnosis?: boolean
  /**
   * NARRATIVE twin of a diagnosis concept: free text a clinician writes to nuance the coded answer.
   *
   * Marked explicitly because free text NEVER crosses the research boundary (`clinicalFacts` drops
   * every `valueType: 'string'` value — it may hide PHI). A form that REQUIRES one of these while
   * leaving the coded diagnosis optional yields dossiers that are scientifically empty, so the
   * architectural sweep in `formDiagnosisRequired.test.ts` refuses that shape.
   */
  isNarrativeDiagnosis?: boolean
  /**
   * STRUCTURED HISTORY concept (SSOT). Its multi-select coded values are projected to the patient
   * dossier summary (`patientHistory`) — union across visits, deduplicated by answer code.
   */
  isHistory?: boolean
  /** Grouping for dossier display when `isHistory` is true. */
  historyFamily?: 'medical' | 'surgical' | 'family' | 'obstetric' | 'habitus'
  /**
   * SEARCHABLE coded value set: too large to render as radios/checkboxes → a search-as-you-type
   * combobox over `frLabel` + `AnswerDef.keywords` (+ `icd10` when the coding pack supplies one),
   * sectioned by the value set's `groups` (e.g. the primary-care diagnosis list). Purely a WIDGET
   * hint; storage/export are unchanged (the value remains the local answer code).
   */
  searchable?: boolean
}

export interface AnswerDef {
  /** OPAQUE IDENTITY, persisted in every Observation value — never displayed, never translated. */
  code: string
  /** SHORTHAND for `{ locale: 'fr', role: 'full' }`. Read via `answerLabel()`. */
  frLabel: string
  /**
   * ICD-10 code of a DIAGNOSIS answer, when the operator supplies one. Never written in a catalogue
   * file: `applyCodingPack()` fills it from `coding-pack.json`, which the project ships empty
   * (`codingPackProblems()` refuses a catalogue that writes one). An annotation for the FHIR/OMOP
   * boundary and the SNIS morbidity table, never the identity.
   */
  icd10?: string
  /** Code of the {@link ValueSetDef.groups} entry the answer is listed under in a sectioned picker. */
  group?: string
  /** Who the answer is offered to (a caesarean is not a past surgery of a man). Absent: everyone. */
  offeredTo?: Eligibility
  /**
   * Optional external diagnosis code. Not populated: SNOMED CT is not shipped.
   * Left on the type so an old record that already stored a value still parses.
   */
  snomed?: string | ConceptMapping
  /**
   * SHORTHAND for French `search` labels: search synonyms and abbreviations, never displayed.
   * `conceptNames()` folds them into `names`, so search has ONE source of synonyms across locales.
   */
  keywords?: string[]
  /** Additional names: other locales, synonyms, search handles. See {@link ConceptName}. */
  names?: ConceptName[]
}

/**
 * A heading a sectioned picker lists answers under — navigation only, it decides nothing about
 * care. Same label shape as an answer, so `conceptLabel()` resolves it per locale.
 */
export type AnswerGroupDef = Pick<AnswerDef, 'code' | 'frLabel' | 'names'>

export interface ValueSetDef {
  id: string
  frLabel: string
  answers: AnswerDef[]
  /**
   * Picker sections, in display order. An answer without `group` is listed under "other"; one
   * whose `group` names none of these is refused by `validateContentPack()`.
   */
  groups?: AnswerGroupDef[]
}

/** A scheduled visit of the CPN calendar (windows in weeks of amenorrhea). */
export interface VisitScheduleEntry {
  rang: number
  code: string
  frLabel: string
  saMin: number
  saMax: number
  saCible: number
  note?: string
}

export type AlertLevel = 'info' | 'warning' | 'critical'

/**
 * WHAT a bound MEANS — a different axis from `level`, which only says how loudly the message is
 * announced. One quantity may carry bounds of all three kinds at once: the fetal heart rate has an
 * input envelope, an emergency floor and a reference interval.
 *
 * - `absolute` — the value is physically IMPOSSIBLE: a data-entry error, not a patient state. It
 *   gates INPUT (`plausibility.ts` / `NUMERIC_BOUNDS`) and never raises a clinical alert.
 * - `critical` — a clinical EMERGENCY bound: crossing it demands action now. Standard laboratory
 *   vocabulary ("critical result"). Do NOT read it as `level: 'critical'` — one is the nature of
 *   the bound, the other the severity of the sentence shown to the clinician.
 * - `normal` — the edge of the REFERENCE INTERVAL: outside is abnormal, not necessarily urgent.
 *   This is the class trend charts paint as the normal zone (`referenceBands.ts`).
 *
 * The three are what the system DOES with a bound, so they cannot be inferred from `level`: a
 * concept may well carry a `normal` and a `critical` upper bound that both fire `warning`.
 */
export type ThresholdClass = 'absolute' | 'critical' | 'normal'

/**
 * A threshold. `class` says what the bound means (impossible / emergency / reference edge), `level`
 * how loudly it speaks. The rule is human-readable text; machine evaluation relies on `predicate`
 * when provided, and on `criteria` to decide whether the bound applies at all.
 */
export interface ThresholdDef {
  conceptCode: string
  level: AlertLevel
  /** Nature of the bound — see {@link ThresholdClass}. Orthogonal to `level`. */
  class: ThresholdClass
  rule: string
  source: string
  /** Machine-evaluable predicate for simple numeric cases. Absent = text rule only. */
  predicate?: ThresholdPredicate
  /**
   * Optional age window (years, inclusive). Omitted bounds default to adult-only (≥ 18) so pregnancy /
   * adult thresholds never paint pediatric patients until age-specific thresholds are signed (§7).
   */
  ageMinYears?: number
  ageMaxYears?: number
  /**
   * Context GUARD: a jsep expression over the patient context (`$age`, `$sex`, `$pregnant`,
   * `$gestationalWeeks`) that decides whether this bound applies. Lets one concept carry several
   * reference intervals — pregnant vs not, adult vs child — instead of duplicating near-identical
   * entries: blood pressure in pregnancy screens for pre-eclampsia, outside it for hypertension.
   *
   * Evaluated by the SAME whitelist interpreter as the form engine (`forms/expr.ts`), so no second
   * expression language enters the product. Unparseable or off-whitelist expressions are refused at
   * pack load (`validateContentPack`), not at first use.
   *
   * ⛔ §7 — populating this field on real thresholds is a CLINICAL act: narrowing a bound to a
   * context stops it firing everywhere else. The mechanism ships ahead of the data, exactly as
   * `ageMinYears`/`ageMaxYears` did.
   */
  criteria?: string
}

/** Simple comparison of a numeric Observation value to a bound (evaluated locally). */
export interface ThresholdPredicate {
  op: '>=' | '>' | '<=' | '<' | '==' | '!='
  value: number
}
