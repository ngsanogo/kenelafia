import { createContext, useContext, useEffect, useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import {
  Button as RACButton,
  ComboBox,
  Collection,
  Header,
  Input as RACInput,
  Label,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  Popover,
} from 'react-aria-components'
import {
  FIELD_GROUP_CLASS,
  FIELD_INNER_CLASS,
  FIELD_LABEL_CLASS,
  SelectField,
} from '@/ui/common/primitives'
import { S } from '@/i18n'
import { getValueSet } from '@/clinical/registry'
import type { AnswerDef, ConceptDef } from '@/clinical/types'
import { conceptLabel } from '@/clinical/conceptNames'
import { offeredAnswers } from '@/clinical/answerEligibility'
import type { EligibilitySubject } from '@kenelafia/domain/programs'
import { answerOptionText, filterAnswers, groupAnswers, type AnswerSection } from './codedSearch'
import { ErrorLine, FieldErrorLine, RequiredMark } from './fieldChrome'

/** Patient + day for sex/age-restricted coded answers; without it every answer is offered. */
export const AnswerAudience = createContext<{ subject: EligibilitySubject; at: Date } | null>(null)

/** The answers of a coded field this patient is offered; the chosen ones always stay. */
function useOfferedAnswers(concept: ConceptDef, chosen: readonly string[]): AnswerDef[] {
  const audience = useContext(AnswerAudience)
  const all = (concept.answerSet ? getValueSet(concept.answerSet)?.answers : undefined) ?? []
  return audience ? offeredAnswers(all, audience.subject, audience.at, chosen) : all
}

/**
 * Searchable coded combobox, sectioned by the value set's groups: filter label/code/keywords; store
 * the local answer CODE.
 */
export function SearchableCodedField({
  label,
  concept,
  value,
  onChange,
  required,
  error,
}: {
  label: string
  concept: ConceptDef
  value: string
  onChange: (v: unknown) => void
  required?: boolean
  error?: string
}) {
  const answers = useOfferedAnswers(concept, value ? [value] : [])
  const selected = answers.find((a) => a.code === value)
  const [inputValue, setInputValue] = useState(() => (selected ? answerOptionText(selected) : ''))

  // Resync the input text when the value changes from outside (prefill, load, correction).
  useEffect(() => {
    const sel = answers.find((a) => a.code === value)
    setInputValue(sel ? answerOptionText(sel) : '')
    // answers is stable (from the registry); resync is keyed on the external value only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])

  const groups = concept.answerSet ? getValueSet(concept.answerSet)?.groups : undefined
  const sections = groupAnswers(filterAnswers(answers, inputValue), groups)

  return (
    <ComboBox
      aria-label={label}
      className="flex flex-col gap-2"
      items={sections}
      selectedKey={value || null}
      inputValue={inputValue}
      onInputChange={setInputValue}
      onSelectionChange={(key) => {
        if (key == null) {
          onChange(undefined)
          setInputValue('')
          return
        }
        const a = answers.find((x) => x.code === key)
        onChange(String(key))
        setInputValue(a ? answerOptionText(a) : '')
      }}
      isInvalid={error ? true : undefined}
      validationBehavior="aria"
      allowsEmptyCollection
      menuTrigger="input"
    >
      <Label className={FIELD_LABEL_CLASS}>
        {label}
        {required ? <RequiredMark /> : null}
      </Label>
      <div className={FIELD_GROUP_CLASS} data-invalid={error ? '' : undefined}>
        <RACInput placeholder={`${S.common.search}…`} className={FIELD_INNER_CLASS} />
        <RACButton className="flex shrink-0 items-center px-3 text-muted" aria-hidden>
          <ChevronDown size={16} />
        </RACButton>
      </div>
      <FieldErrorLine>{error}</FieldErrorLine>
      <Popover className="max-h-72 w-(--trigger-width) overflow-auto rounded-md bg-surface shadow-overlay">
        <ListBox<AnswerSection>
          className="p-1 outline-none"
          renderEmptyState={() => (
            <div className="px-3 py-2 text-sm text-muted">{S.common.noResult}</div>
          )}
        >
          {(section) => (
            <ListBoxSection id={section.id}>
              <Header className="px-3 pt-2 pb-1 text-xs font-semibold text-muted">
                {section.label}
              </Header>
              <Collection items={section.items}>
                {(a) => (
                  <ListBoxItem
                    id={a.code}
                    textValue={answerOptionText(a)}
                    // `data-focused`, not `focus:`: the focus itself stays in the search field.
                    // Weaker than `selected:` so Enter's choice stays distinct from the one already stored.
                    className="flex cursor-pointer items-baseline justify-between gap-2 rounded-sm px-3 py-2 text-sm text-ink outline-none transition-colors hover:bg-fill data-focused:bg-fill selected:bg-fill-strong selected:font-semibold"
                  >
                    <span className="min-w-0 break-words">{conceptLabel(a)}</span>
                    {a.icd10 ? (
                      <span className="shrink-0 text-xs text-muted tabular-nums">{a.icd10}</span>
                    ) : null}
                  </ListBoxItem>
                )}
              </Collection>
            </ListBoxSection>
          )}
        </ListBox>
      </Popover>
    </ComboBox>
  )
}

export function CodedSelect({
  label,
  concept,
  value,
  onChange,
  required,
  error,
}: {
  label: string
  concept: ConceptDef
  value: string
  onChange: (v: unknown) => void
  required?: boolean
  error?: string
}) {
  const answers = useOfferedAnswers(concept, value ? [value] : [])
  const options = [
    { key: '', label: required ? S.common.selectPlaceholder : S.common.notProvided },
    ...answers.map((a) => ({ key: a.code, label: conceptLabel(a) })),
  ]
  return (
    <SelectField
      label={label}
      options={options}
      selectedKey={value}
      onChange={(k) => onChange(k || undefined)}
      isRequired={required}
      errorMessage={error}
    />
  )
}

/** Multi-select checklist across the row; ticked answers read in bold. */
export function CheckboxesField({
  label,
  concept,
  value,
  onChange,
  error,
}: {
  label: string
  concept: ConceptDef
  value: string[]
  onChange: (v: unknown) => void
  error?: string
}) {
  const errorId = useId()
  const answers = useOfferedAnswers(concept, value)
  const toggle = (code: string, on: boolean) => {
    const next = on ? [...value, code] : value.filter((c) => c !== code)
    onChange(next.length ? next : undefined)
  }
  return (
    <fieldset aria-describedby={error ? errorId : undefined}>
      <legend className={`mb-1 ${FIELD_LABEL_CLASS}`}>{label}</legend>
      <div className="gap-x-6 sm:columns-2 lg:columns-3">
        {answers.map((a) => {
          const checked = value.includes(a.code)
          return (
            <label
              key={a.code}
              className="flex min-h-8 cursor-pointer break-inside-avoid items-center gap-3 text-sm text-ink"
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => toggle(a.code, e.target.checked)}
                className="size-4 shrink-0 accent-ink"
              />
              <span className={`min-w-0 break-words ${checked ? 'font-semibold' : ''}`}>
                {conceptLabel(a)}
              </span>
            </label>
          )
        })}
      </div>
      {error ? <ErrorLine id={errorId}>{error}</ErrorLine> : null}
    </fieldset>
  )
}

/** One answer among a few, as chips: the chosen chip is ink on the page colour. */
export function RadioField({
  label,
  concept,
  value,
  onChange,
  required,
  error,
}: {
  label: string
  concept: ConceptDef
  value: string
  onChange: (v: unknown) => void
  required?: boolean
  error?: string
}) {
  const errorId = useId()
  const answers = useOfferedAnswers(concept, value ? [value] : [])
  return (
    <fieldset aria-describedby={error ? errorId : undefined}>
      <legend className={`mb-2 ${FIELD_LABEL_CLASS}`}>
        {label}
        {required ? <RequiredMark /> : null}
      </legend>
      <div className="flex flex-wrap gap-2">
        {answers.map((a) => (
          <label
            key={a.code}
            className={`flex min-h-10 cursor-pointer items-center rounded-md px-3 text-sm transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink ${
              value === a.code
                ? 'bg-ink font-semibold text-page'
                : 'bg-fill text-ink hover:bg-fill-strong'
            }`}
          >
            <input
              type="radio"
              name={concept.code}
              value={a.code}
              checked={value === a.code}
              onChange={() => onChange(a.code)}
              className="sr-only"
            />
            {conceptLabel(a)}
          </label>
        ))}
      </div>
      {error ? <ErrorLine id={errorId}>{error}</ErrorLine> : null}
    </fieldset>
  )
}
