import type { ObservationValue } from './entities'

/**
 * The persisted FORM DIALECT — item tree aligned with FHIR Questionnaire. A form is DATA (never
 * code): "new program = new JSON". Each field points at a stable concept CODE (Observation
 * identity); conditions/calculations target the LOCAL `linkId` (never the concept name). Widget is
 * distinct from datatype.
 *
 * This lives in `domain/` and not in `forms/` because a definition is not merely the engine's
 * input: it is the payload of a `FormDefinition` ENTITY — sealed, synchronised, and frozen for as
 * long as any response references its version. `forms/` evaluates this dialect; it does
 * not own it.
 */

/** Item types — runtime array (source of truth) + derived type, kept in lockstep. */
export const ITEM_TYPES = ['group', 'field'] as const
export type ItemType = (typeof ITEM_TYPES)[number]

/**
 * Widget hints (override default datatype→widget resolution). Runtime array + derived type →
 * structural validation at ingestion can check membership without hand-maintaining lists.
 */
export const WIDGET_HINTS = [
  'number',
  'text',
  'textarea',
  'select',
  'search', // searchable combobox for a LARGE coded value set (e.g. the diagnosis list)
  'radio',
  'checkboxes',
  'switch',
  'date',
] as const
export type WidgetHint = (typeof WIDGET_HINTS)[number]

/**
 * WHOSE fact a field captures — the record's, or the day's.
 *
 * `response` (the default) is a measurement of this visit: weight, blood pressure, fundal height.
 * Repeating it at the next visit is the point.
 *
 * `patient` is an attribute of the RECORD that a visit merely reads back: ABO group, rhesus. It is
 * written when first learnt and when it CHANGES, and not otherwise — see `saveFilledForm`. Without
 * it, `prefillFromPrevious` copies the known value into every visit's form and the save path
 * records it again, turning one real determination into a false one at every later visit —
 * harmless on screen, false in the data, and this product's output IS the data.
 *
 * There is deliberately no `encounter` value. In this model an `Observation` is already bound to
 * its encounter, so an "encounter scope" would be a second name for `response`. Adding it later is
 * a pure widening of this union with no stored data to migrate, so nothing is foreclosed.
 */
export const FORM_FIELD_SCOPES = ['response', 'patient'] as const
export type FormFieldScope = (typeof FORM_FIELD_SCOPES)[number]

export interface FormItem {
  linkId: string // stable LOCAL identity (target of enableWhen/calc)
  type: ItemType
  text?: string // section title / label (otherwise derived from concept)
  help?: string
  conceptCode?: string // field: captured concept (valueType/unit/value set via registry)
  /**
   * Whose fact this field captures — see `FormFieldScope`. Default `response`.
   *
   * Orthogonal to `prefillFromPrevious`, and the two answer different questions: prefill decides
   * what the clinician SEES (the known value, so they need not retype it), scope decides what gets
   * WRITTEN (nothing, unless it changed). A `patient` field is prefilled automatically — showing it
   * blank would invite exactly the retyping the scope exists to stop making noise.
   */
  scope?: FormFieldScope
  required?: boolean
  readOnly?: boolean // derived field (calculatedExpression) — not entered
  /** Safe expression → boolean: field is visible/active only when true (default: always). */
  enableWhen?: string
  /** Safe expression → value: DERIVED field (gestational age, EDD, BMI). Recalculated in cascade. */
  calculatedExpression?: string
  widget?: WidgetHint
  /**
   * GROUP only: render this group as the longitudinal flowsheet — previous visits side by side,
   * columns = visits, rows = concepts — instead of the entry grid.
   *
   * The clinician decides by reading the trend (weight, blood pressure, fundal height) AT THE
   * MOMENT OF ENTRY, not in a separate screen. Marking the group rather than adding a screen keeps
   * that a property of the FORM, so a new programme declares its own longitudinal block in JSON
   * with no code change — the same reasoning as every other flag here.
   *
   * OPTIONAL and additive on purpose: a `FormDefinition` is sealed and FROZEN once a response
   * references its version, so definitions stored before this flag existed stay valid
   * and no data migration is required. Never make it required.
   *
   * The panel itself is supplied by the host screen (`FormRenderer`'s `renderLongitudinal`), which
   * is what keeps the renderer pure: the flowsheet needs the patient's history, and a renderer that
   * fetched it would evaluate and store — the two things this dialect's renderer must not do. A
   * host that supplies nothing (print, a programme with no longitudinal context) falls through to
   * the ordinary grid, which renders nothing for a group with no fields.
   */
  longitudinal?: boolean
  items?: FormItem[] // children of a group
  // Entry flags (keyboard shortcuts, previous value, graphable…)
  prefillFromPrevious?: boolean // P: prefill from previous visit
  graphable?: boolean // G: traceable on a chart
}

export interface FormDefinition {
  code: string // form identity
  /**
   * FROZEN version of this definition, persisted on every `FormResponse` filled under it.
   *
   * The pair (`code`, `version`) is an IMMUTABLE identity: once a response references it, the bytes
   * behind it may never change again, or every response filled under the old bytes is silently
   * reinterpreted by the new ones. `ensureFormDefinitionSnapshot` enforces that by refusing a
   * second, different definition for a version already stored.
   */
  version: string
  title: string
  items: FormItem[] // root level = sections (groups)
}

/**
 * What a human ENTERED, keyed by the form's own `FormItem.linkId`.
 *
 * `linkId` and not `conceptCode`: the concept is what the fact means, the linkId is which question
 * asked for it. Two fields may legitimately capture the same concept (a value entered at triage and
 * confirmed in consultation), and only the linkId tells them apart when the response is replayed.
 *
 * DERIVED values are deliberately absent. They are a function of this definition, these answers and
 * the clinical context of the day, and they are already persisted where they belong — as
 * `Observation`s carrying `derived: true` and their `derivedFrom` recipe. Recording them here as
 * well would create a second truth free to drift from the first.
 */
export type FormAnswers = Readonly<Record<string, ObservationValue>>
