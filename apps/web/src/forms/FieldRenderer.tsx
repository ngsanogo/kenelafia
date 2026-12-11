import { useId } from 'react'
import { Field } from '@/ui/common/primitives'
import type { FormItem, WidgetHint } from '@kenelafia/domain/forms'
import { getConcept } from '@/clinical/registry'
import type { ConceptDef } from '@/clinical/types'
import { CheckboxesField, CodedSelect, RadioField, SearchableCodedField } from './codedFields'
import { FlagLine, type FieldFlag } from './fieldChrome'
import { fieldLabel } from './fieldLabel'
import { BooleanField, DerivedField, MeasureField, TextAreaField } from './fieldWidgets'

export { AnswerAudience } from './codedFields'
export type { FieldFlag } from './fieldChrome'

/**
 * One field from its concept datatype (widget resolution, keyboard-first). Derived = read-only.
 */
export function FieldRenderer({
  item,
  value,
  error,
  flag,
  onChange,
}: {
  item: FormItem
  value: unknown
  error?: string
  flag?: FieldFlag
  onChange: (value: unknown) => void
}) {
  const flagId = useId()
  const concept = item.conceptCode ? getConcept(item.conceptCode) : undefined
  const label = fieldLabel(item)

  if (!concept) return null

  const flagLine = flag ? <FlagLine id={flagId} flag={flag} /> : null

  if (item.readOnly || item.calculatedExpression) {
    return (
      <div className="flex flex-col gap-2">
        <DerivedField label={label} value={value} unit={displayUnit(concept)} />
        {flagLine}
      </div>
    )
  }

  const widget = item.widget ?? defaultWidgetFor(concept)
  return (
    <div className={`flex flex-col gap-2 ${widget === 'switch' ? 'mt-auto' : ''}`}>
      {renderControl(widget, concept, item, value, onChange, label, {
        error,
        describedBy: flag ? flagId : undefined,
      })}
      {flagLine}
    </div>
  )
}

/**
 * Effective widget: form override else datatype default (compat checked at ingestion).
 */
export function effectiveWidget(item: FormItem): WidgetHint | undefined {
  const concept = item.conceptCode ? getConcept(item.conceptCode) : undefined
  return item.widget ?? (concept ? defaultWidgetFor(concept) : undefined)
}

/** Display unit, or nothing for UCUM count annotations (`{plates}`) — label already names the count. */
function displayUnit(concept: ConceptDef): string | undefined {
  return concept.unit && !/^\{.*\}$/.test(concept.unit) ? concept.unit : undefined
}

/** Default widget for a concept from its datatype (overridden by `item.widget` when present). */
function defaultWidgetFor(concept: ConceptDef): WidgetHint {
  switch (concept.valueType) {
    case 'quantity':
    case 'integer':
      return 'number'
    case 'string':
      return 'text'
    case 'boolean':
      return 'switch'
    case 'dateTime':
      return 'date'
    case 'code':
      if (concept.searchable) return 'search'
      return concept.multiSelect ? 'checkboxes' : 'select'
    default:
      return 'text'
  }
}

interface FieldMessages {
  error?: string
  /** Id of the flag line under the field, so a screen reader hears it with the value. */
  describedBy?: string
}

function renderControl(
  widget: WidgetHint,
  concept: ConceptDef,
  item: FormItem,
  value: unknown,
  onChange: (v: unknown) => void,
  label: string,
  { error, describedBy }: FieldMessages,
) {
  switch (widget) {
    case 'number':
      return (
        <MeasureField
          label={label}
          unit={displayUnit(concept)}
          integer={concept.valueType === 'integer'}
          value={typeof value === 'number' ? value : NaN}
          onChange={(n) => onChange(Number.isNaN(n) ? undefined : n)}
          required={item.required}
          error={error}
          describedBy={describedBy}
        />
      )
    case 'text':
      return (
        <Field
          label={label}
          value={typeof value === 'string' ? value : ''}
          onChange={(v) => onChange(v || undefined)}
          isRequired={item.required}
          errorMessage={error}
          aria-describedby={describedBy}
          autoComplete="off"
        />
      )
    case 'textarea':
      return (
        <TextAreaField
          label={label}
          value={typeof value === 'string' ? value : ''}
          onChange={onChange}
          required={item.required}
          error={error}
        />
      )
    case 'switch':
      return <BooleanField label={label} value={value === true} onChange={onChange} error={error} />
    case 'date':
      return (
        <Field
          type="date"
          label={label}
          value={typeof value === 'string' ? value : ''}
          onChange={(v) => onChange(v || undefined)}
          isRequired={item.required}
          errorMessage={error}
        />
      )
    case 'radio':
      return (
        <RadioField
          label={label}
          concept={concept}
          value={typeof value === 'string' ? value : ''}
          onChange={onChange}
          required={item.required}
          error={error}
        />
      )
    case 'checkboxes':
      return (
        <CheckboxesField
          label={label}
          concept={concept}
          value={stringCodes(value)}
          onChange={onChange}
          error={error}
        />
      )
    case 'select':
      return (
        <CodedSelect
          label={label}
          concept={concept}
          value={typeof value === 'string' ? value : ''}
          onChange={onChange}
          required={item.required}
          error={error}
        />
      )
    case 'search':
      return (
        <SearchableCodedField
          label={label}
          concept={concept}
          value={typeof value === 'string' ? value : ''}
          onChange={onChange}
          required={item.required}
          error={error}
        />
      )
    default:
      return null
  }
}

/**
 * String codes from an unknown value. `Array.isArray` on `unknown` narrows to `any[]` —
 * filter to strings so a non-code list cannot render as codes.
 */
function stringCodes(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}
