import type { FormResponse, ObservationValue } from '@kenelafia/domain/entities'
import type { FormDefinition, FormItem } from '@kenelafia/domain/forms'
import type { ConceptDef } from '@/clinical/types'
import { EXTERNAL_SYSTEM, CODE_SYSTEM, FHIR_BASE, EXTENSION } from '@kenelafia/domain/fhir/namespace'
import { getConcept, getValueSet, conceptToCodeable } from '@/clinical/registry'
import { conceptLabel } from '@/clinical/conceptNames'
import type { FhirExtension, FhirResource } from './types'
import { answerFhirLabel, meta, ref, syncExtensions } from './common'

// ── Form dialect → FHIR Questionnaire / QuestionnaireResponse ──────────────────────────────
//
// The form DIALECT (`@kenelafia/domain/forms`) is already a group/field tree whose fields point at
// concept codes, aligned with FHIR Questionnaire. `Questionnaire` is the blank form (definition);
// `QuestionnaireResponse` is one filled instance, and it EMBEDS its own FROZEN definition as a
// `contained` Questionnaire carrying its version, because a form definition is revised while the
// responses to the old one stay in the chart: a form read years later carries the exact questions
// it was answered against, with no server and no separate catalogue lookup.

/** Recursively flattens a form item tree (groups + fields), preserving reading order. */
function flattenFormItems(items: FormItem[]): FormItem[] {
  const out: FormItem[] = []
  for (const it of items) {
    out.push(it)
    if (it.items?.length) out.push(...flattenFormItems(it.items))
  }
  return out
}

/**
 * FHIR `Questionnaire.item.type` from the field's concept datatype (+ widget refinements). A group
 * is a `group`; a field with no resolvable concept datatype degrades to free text rather than
 * fabricate a type it cannot honour.
 */
function questionnaireItemType(item: FormItem, concept: ConceptDef | undefined): string {
  if (item.type === 'group') return 'group'
  switch (concept?.valueType) {
    case 'code':
      return 'choice'
    case 'quantity':
      return 'quantity'
    case 'integer':
      return 'integer'
    case 'boolean':
      return 'boolean'
    case 'dateTime':
      return item.widget === 'date' ? 'date' : 'dateTime'
    case 'string':
      return item.widget === 'textarea' ? 'text' : 'string'
    default:
      return item.widget === 'textarea' ? 'text' : 'string'
  }
}

/**
 * `answerOption[]` for a coded field: the value set's answers as LOCAL codings, so the blank form is
 * self-descriptive on a USB key. Deliberately local-only — the answer set is the form's own closed
 * vocabulary, not a per-patient candidate diagnosis, so the ICD-10 disclosure barrier (which governs
 * a patient's classified data) does not apply to a definition.
 */
function questionnaireAnswerOptions(
  concept: ConceptDef | undefined,
): Record<string, unknown>[] | undefined {
  if (!concept?.answerSet) return undefined
  const vs = getValueSet(concept.answerSet)
  if (!vs) return undefined
  return vs.answers.map((a) => ({
    valueCoding: { system: CODE_SYSTEM.valueSet, code: a.code, display: conceptLabel(a) },
  }))
}

/** One `FormItem` → one `Questionnaire.item` (recursive for groups). */
function questionnaireItem(item: FormItem): Record<string, unknown> {
  const concept = item.conceptCode ? getConcept(item.conceptCode) : undefined
  const out: Record<string, unknown> = {
    linkId: item.linkId,
    type: questionnaireItemType(item, concept),
  }
  // Explicit label, else the concept's own label (self-descriptive, no registry needed downstream).
  const text = item.text ?? (concept ? conceptLabel(concept) : undefined)
  if (text) out.text = text
  // Link the question to its concept — local identity + any external codings the concept declares.
  if (concept) out.code = conceptToCodeable(item.conceptCode!).coding
  if (item.required) out.required = true
  if (item.readOnly) out.readOnly = true
  if (concept?.multiSelect) out.repeats = true
  const answerOption = questionnaireAnswerOptions(concept)
  if (answerOption) out.answerOption = answerOption
  // Conditional visibility and derivation are carried VERBATIM as namespaced extensions — the local
  // safe-expression dialect is not FHIR's structured `enableWhen`, and inventing one would lie.
  const extension: FhirExtension[] = []
  if (item.enableWhen) {
    extension.push({ url: EXTENSION.enableWhenExpression, valueString: item.enableWhen })
  }
  if (item.calculatedExpression) {
    extension.push({ url: EXTENSION.calculatedExpression, valueString: item.calculatedExpression })
  }
  if (extension.length) out.extension = extension
  if (item.items?.length) out.item = item.items.map(questionnaireItem)
  return out
}

/**
 * `FormDefinition` → FHIR R4 `Questionnaire`. Version-scoped stable id (`<code>-<version>`), so the
 * same code at two versions is two Questionnaires — a definition IS its version. A
 * `-draft` version projects `status: draft`; anything else is `active`.
 */
export function formDefinitionToFhir(def: FormDefinition): FhirResource {
  return {
    resourceType: 'Questionnaire',
    id: `${def.code}-${def.version}`,
    url: `${FHIR_BASE}/Questionnaire/${def.code}`,
    version: def.version,
    name: def.code,
    title: def.title,
    status: def.version.endsWith('-draft') ? 'draft' : 'active',
    item: def.items.map(questionnaireItem),
  }
}

/** FHIR `QuestionnaireResponse.status` from our internal response status (1:1). */
function questionnaireResponseStatus(s: FormResponse['status']): 'in-progress' | 'completed' {
  return s === 'completed' ? 'completed' : 'in-progress'
}

/** One answered field → `QuestionnaireResponse.item.answer[]` (multiple entries for a multi-select). */
function questionnaireResponseAnswers(
  item: FormItem,
  value: ObservationValue,
): Record<string, unknown>[] {
  const concept = item.conceptCode ? getConcept(item.conceptCode) : undefined
  if (concept?.valueType === 'code') {
    const codes = Array.isArray(value) ? value : [value]
    return codes.map((c) => {
      const code = String(c)
      const display = concept.answerSet ? answerFhirLabel(concept.answerSet, code) : undefined
      return { valueCoding: { system: CODE_SYSTEM.valueSet, code, ...(display ? { display } : {}) } }
    })
  }
  switch (concept?.valueType) {
    case 'quantity':
      return [
        {
          valueQuantity: {
            value: value as number,
            ...(concept.unit ? { unit: concept.unit } : {}),
            ...(concept.unitCode ? { system: EXTERNAL_SYSTEM.ucum, code: concept.unitCode } : {}),
          },
        },
      ]
    case 'integer':
      return [{ valueInteger: value }]
    case 'boolean':
      return [{ valueBoolean: value }]
    case 'dateTime':
      return [{ valueDateTime: String(value) }]
    case 'string':
      return [{ valueString: String(value) }]
    default:
      // No resolvable concept (linkId absent from the frozen definition, or a malformed field):
      // keep the datum losslessly as a string rather than DROP it — a silent drop is a fail-open.
      return Array.isArray(value)
        ? value.map((v) => ({ valueString: String(v) }))
        : [{ valueString: String(value) }]
  }
}

/**
 * `FormResponse` + its FROZEN `FormDefinition` → FHIR R4 `QuestionnaireResponse`.
 *
 * The definition travels WITH the response as a `contained` Questionnaire, referenced by a fragment
 * (`questionnaire: '#<id>'`): the response is self-describing — no server, no catalogue lookup needed
 * to know which questions were asked. `caller` passes the definition read from the stored
 * `FormDefinitionEntity`, so the snapshot is exactly the version the response was filled
 * under. Answers are projected in the definition's reading order; any answer whose `linkId` is not in
 * the definition is still carried (as a string) rather than lost.
 */
export function formResponseToFhir(response: FormResponse, definition: FormDefinition): FhirResource {
  const snapshot = formDefinitionToFhir(definition)
  const fields = flattenFormItems(definition.items)
  const known = new Set(fields.map((f) => f.linkId))
  const answered = (linkId: string): boolean =>
    linkId in response.answers && response.answers[linkId] !== undefined
  // Definition order first (the order the clinician read the form in), then any orphan answers.
  const item: Record<string, unknown>[] = []
  for (const field of fields) {
    if (!answered(field.linkId)) continue
    const entry: Record<string, unknown> = {
      linkId: field.linkId,
      answer: questionnaireResponseAnswers(field, response.answers[field.linkId]),
    }
    if (field.text) entry.text = field.text
    item.push(entry)
  }
  for (const [linkId, value] of Object.entries(response.answers)) {
    if (value === undefined || known.has(linkId)) continue
    item.push({ linkId, answer: [{ valueString: String(value) }] })
  }
  return {
    resourceType: 'QuestionnaireResponse',
    id: response.id,
    meta: meta(response),
    extension: syncExtensions(response),
    // The frozen definition snapshot embedded WITH the response: the questions it answered.
    contained: [snapshot],
    questionnaire: `#${snapshot.id}`,
    status: questionnaireResponseStatus(response.status),
    subject: ref('Patient', response.patientId),
    encounter: ref('Encounter', response.encounterId),
    authored: response.updatedAt,
    item,
  }
}
