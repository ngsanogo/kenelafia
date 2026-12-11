import { useMemo, useState } from 'react'
import { X } from 'lucide-react'
import { filterAnswers } from '@/forms/codedSearch'
import type { AnswerDef } from '@/clinical/types'
import { S } from '@/i18n'
import { conceptLabel } from '@/clinical/conceptNames'

/**
 * Reusable searchable MULTI-SELECT picker for coded cohort criteria (diagnoses, allergens,
 * antecedents…). SSOT of the picker chrome — accent-folded token search over any `AnswerDef[]` via
 * `codedSearch`, storing local answer codes. Labels/placeholder come from i18n (the caller passes the
 * right `cohort.*` strings); an optional `secondaryOf` renders a trailing code (ICD-10, category…).
 */
export function CodedCriterionPicker({
  legend,
  placeholder,
  suggestionsId,
  suggestionsLabel,
  hint,
  removeLabel,
  answers,
  selected,
  onChange,
  secondaryOf,
  limit = 40,
}: {
  legend: string
  placeholder: string
  suggestionsId: string
  suggestionsLabel: string
  hint: string
  /** aria-label for the remove button, with `{label}` replaced by the answer label. */
  removeLabel: string
  answers: AnswerDef[]
  selected: Set<string>
  onChange: (next: Set<string>) => void
  secondaryOf?: (a: AnswerDef) => string | undefined
  limit?: number
}) {
  const byCode = useMemo(() => new Map(answers.map((a) => [a.code, a])), [answers])
  const [query, setQuery] = useState('')

  const filtered = filterAnswers(answers, query, limit)
  const selectedRows = [...selected]
    .map((code) => byCode.get(code))
    .filter((a): a is AnswerDef => a != null)
    .sort((a, b) => conceptLabel(a).localeCompare(conceptLabel(b), 'fr'))

  function add(code: string) {
    onChange(new Set([...selected, code]))
    setQuery('')
  }

  function remove(code: string) {
    const next = new Set(selected)
    next.delete(code)
    onChange(next)
  }

  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-sm font-medium text-ink">{legend}</legend>

      {selectedRows.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {selectedRows.map((a) => {
            const secondary = secondaryOf?.(a)
            return (
              <li key={a.code}>
                <span className="inline-flex max-w-full items-center gap-1 rounded-md bg-fill-strong py-1 pr-1 pl-3 text-sm font-semibold text-ink">
                  <span className="break-words">
                    {conceptLabel(a)}
                    {secondary ? (
                      <span className="font-normal text-muted tabular-nums"> · {secondary}</span>
                    ) : null}
                  </span>
                  <button
                    type="button"
                    className="grid size-6 shrink-0 place-items-center rounded-sm text-muted transition-colors hover:bg-fill hover:text-ink"
                    aria-label={removeLabel.replace('{label}', conceptLabel(a))}
                    onClick={() => remove(a.code)}
                  >
                    <X size={16} aria-hidden />
                  </button>
                </span>
              </li>
            )
          })}
        </ul>
      ) : null}

      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={placeholder}
        aria-label={legend}
        className="min-h-10 w-full rounded-t-md border-0 border-b border-edge bg-fill px-3 py-2 text-sm text-ink transition-colors placeholder:text-muted hover:bg-fill-strong"
        aria-controls={suggestionsId}
      />

      <ul
        id={suggestionsId}
        tabIndex={0}
        className="max-h-48 overflow-auto rounded-md bg-fill p-1"
        role="listbox"
        aria-label={suggestionsLabel}
      >
        {filtered.length === 0 ? (
          <li role="presentation" className="px-3 py-2 text-sm text-muted">
            {S.common.noResult}
          </li>
        ) : (
          filtered.map((a) => {
            const picked = selected.has(a.code)
            const secondary = secondaryOf?.(a)
            return (
              <li
                key={a.code}
                role="option"
                aria-selected={picked}
                aria-disabled={picked || undefined}
                className={`flex w-full items-baseline justify-between gap-2 rounded-sm px-3 py-2 text-left text-sm transition-colors ${
                  picked
                    ? 'cursor-default font-semibold text-muted'
                    : 'cursor-pointer text-ink hover:bg-fill-strong'
                }`}
                onClick={() => {
                  if (!picked) add(a.code)
                }}
                onKeyDown={(e) => {
                  if (picked) return
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    add(a.code)
                  }
                }}
              >
                <span className="break-words">{conceptLabel(a)}</span>
                {secondary ? (
                  <span className="shrink-0 text-xs text-muted tabular-nums">{secondary}</span>
                ) : null}
              </li>
            )
          })
        )}
      </ul>
      <p className="text-sm text-muted">{hint}</p>
    </fieldset>
  )
}
