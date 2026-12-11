import { useId, useMemo, type ReactNode } from 'react'
import type { FormDefinition, FormItem } from '@kenelafia/domain/forms'
import type { EligibilitySubject } from '@kenelafia/domain/programs'
import type { FormState } from './engine'
import { AnswerAudience, effectiveWidget, FieldRenderer, type FieldFlag } from './FieldRenderer'

/**
 * Pure presentation of a form from definition + engine state. Host owns answers; hands in
 * `renderLongitudinal` / `flags` so this module never fetches history or evaluates clinical rules.
 */
export function FormRenderer({
  def,
  state,
  answers,
  onChange,
  flags,
  renderLongitudinal,
  patient,
  at,
  showErrors = true,
  renderField,
}: {
  def: FormDefinition
  state: FormState
  answers: Record<string, unknown>
  onChange: (linkId: string, value: unknown) => void
  /** Abnormal values, by concept code, as the host's alert rules and entry checks found them. */
  flags?: Readonly<Record<string, FieldFlag>>
  /** Panel for groups marked `longitudinal`. Omitted ⇒ those groups render as ordinary groups. */
  renderLongitudinal?: (item: FormItem) => ReactNode
  /** Who the form is for: answers reserved to another sex or age are not offered. */
  patient?: EligibilitySubject
  /** The visit's date (ISO), for the patient's age. Required with `patient`. */
  at?: string
  /** Show field errors only after submit (avoids a wall of "required" on first open). */
  showErrors?: boolean
  /** Host wrap around the default field; `undefined` keeps the default. */
  renderField?: (item: FormItem, field: ReactNode) => ReactNode | undefined
}) {
  const audience = useMemo(
    () => (patient && at ? { subject: patient, at: new Date(at) } : null),
    [patient, at],
  )
  return (
    <AnswerAudience.Provider value={audience}>
      <FormBody
        def={def}
        state={state}
        answers={answers}
        onChange={onChange}
        flags={flags}
        renderLongitudinal={renderLongitudinal}
        showErrors={showErrors}
        renderField={renderField}
      />
    </AnswerAudience.Provider>
  )
}

function FormBody({
  def,
  state,
  answers,
  onChange,
  flags,
  renderLongitudinal,
  showErrors,
  renderField,
}: {
  def: FormDefinition
  state: FormState
  answers: Record<string, unknown>
  onChange: (linkId: string, value: unknown) => void
  flags?: Readonly<Record<string, FieldFlag>>
  renderLongitudinal?: (item: FormItem) => ReactNode
  showErrors: boolean
  renderField?: (item: FormItem, field: ReactNode) => ReactNode | undefined
}) {
  return (
    <div className="flex flex-col gap-8">
      {def.items.map((section) => (
        <Section
          key={section.linkId}
          item={section}
          depth={0}
          state={state}
          answers={answers}
          onChange={onChange}
          flags={flags}
          renderLongitudinal={renderLongitudinal}
          showErrors={showErrors}
          renderField={renderField}
        />
      ))}
    </div>
  )
}

/** One group: heading + fields; top-level `h3`, nested `h4`. */
function Section({
  item,
  depth,
  state,
  answers,
  onChange,
  flags,
  renderLongitudinal,
  showErrors,
  renderField,
}: {
  item: FormItem
  depth: number
  state: FormState
  answers: Record<string, unknown>
  onChange: (linkId: string, value: unknown) => void
  flags?: Readonly<Record<string, FieldFlag>>
  renderLongitudinal?: (item: FormItem) => ReactNode
  showErrors: boolean
  renderField?: (item: FormItem, field: ReactNode) => ReactNode | undefined
}) {
  const headingId = useId()
  // Longitudinal groups have no leaf fields — render the panel before the emptiness check.
  if (item.longitudinal && renderLongitudinal) return <>{renderLongitudinal(item)}</>

  const children = item.items ?? []
  const visible = children.filter((c) => c.type === 'group' || state.enabled[c.linkId])
  if (visible.length === 0) return null

  const Heading = depth === 0 ? 'h3' : 'h4'
  return (
    <section aria-labelledby={item.text ? headingId : undefined} className="flex flex-col gap-4">
      {item.text ? (
        <Heading
          id={headingId}
          className={`font-semibold text-ink ${depth === 0 ? 'text-base' : 'text-sm'}`}
        >
          {item.text}
        </Heading>
      ) : null}
      {/* Two columns, not three: a label that wraps in a narrow column pushes its field below its
          neighbour's, and the row stops reading as one. */}
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        {visible.map((child) =>
          child.type === 'group' ? (
            <div key={child.linkId} className={WIDE}>
              <Section
                item={child}
                depth={depth + 1}
                state={state}
                answers={answers}
                onChange={onChange}
                flags={flags}
                renderLongitudinal={renderLongitudinal}
                showErrors={showErrors}
                renderField={renderField}
              />
            </div>
          ) : (
            <FieldCell
              key={child.linkId}
              item={child}
              renderField={renderField}
              field={
                <FieldRenderer
                  item={child}
                  value={
                    child.readOnly || child.calculatedExpression
                      ? state.values[child.linkId]
                      : answers[child.linkId]
                  }
                  error={showErrors ? state.errors[child.linkId] : undefined}
                  flag={child.conceptCode ? flags?.[child.conceptCode] : undefined}
                  onChange={(v) => onChange(child.linkId, v)}
                />
              }
            />
          ),
        )}
      </div>
    </section>
  )
}

/** Default field, or host wrap on a whole row. */
function FieldCell({
  item,
  field,
  renderField,
}: {
  item: FormItem
  field: ReactNode
  renderField?: (item: FormItem, field: ReactNode) => ReactNode | undefined
}) {
  const hosted = renderField?.(item, field)
  if (hosted !== undefined) return <div className={`flex flex-col ${WIDE}`}>{hosted}</div>
  return <div className={`flex flex-col ${fieldSpan(item)}`}>{field}</div>
}

const WIDE = 'sm:col-span-2'

/** Textarea/checklists/notes span the full grid row. */
function fieldSpan(item: FormItem): string {
  const widget = effectiveWidget(item)
  if (widget === 'textarea' || widget === 'checkboxes' || item.conceptCode?.includes('notes')) {
    return WIDE
  }
  return ''
}
