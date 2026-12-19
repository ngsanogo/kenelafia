import { useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { FIELD_CLASS } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { answerOptionText, filterAnswers } from '@/forms/codedSearch'
import { allDiagnosisPicks } from '@/clinical/registry'

/** One selectable diagnosis: the concept that owns it and its coded answer. */
export type DiagnosisPick = ReturnType<typeof allDiagnosisPicks>[number]

/**
 * Search the coded diagnosis catalogs (obstetric + general) and pick ONE (concept, answer) pair —
 * the problem list's "add a problem" and the term-coding queue in Settings.
 *
 * Picks are keyed by the answer OBJECT, not its code: two catalogs share `INFECTION-URINAIRE`
 * (the general one and the pregnancy one), and a code-keyed map silently resolved both to the first.
 */
export function DiagnosisPickField({
  label,
  selected,
  onSelect,
  autoFocus = false,
}: {
  label: string
  selected: DiagnosisPick | null
  onSelect: (pick: DiagnosisPick | null) => void
  autoFocus?: boolean
}) {
  const picks = useMemo(() => allDiagnosisPicks(), [])
  const answers = useMemo(() => picks.map((p) => p.answer), [picks])
  const pickOf = useMemo(() => new Map(picks.map((p) => [p.answer, p])), [picks])
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus()
  }, [autoFocus])
  const suggestions = useMemo(
    () => filterAnswers(answers, query, 12).flatMap((a) => pickOf.get(a) ?? []),
    [answers, pickOf, query],
  )

  return (
    <div className="flex flex-col gap-1">
      <label className="flex flex-col gap-2">
        <span className="text-sm font-medium text-ink">{label}</span>
        <input
          ref={inputRef}
          type="search"
          value={selected ? answerOptionText(selected.answer) : query}
          onChange={(e) => {
            setQuery(e.target.value)
            onSelect(null)
          }}
          placeholder={S.patient.problemsSearchPlaceholder}
          className={FIELD_CLASS}
        />
      </label>
      {!selected && suggestions.length > 0 ? (
        <ul className="max-h-60 overflow-auto">
          {suggestions.map((p) => (
            <li key={`${p.conceptCode}:${p.answer.code}`}>
              <button
                type="button"
                className="w-full rounded-md px-3 py-2 text-left text-sm break-words text-ink transition-colors hover:bg-fill"
                onClick={() => {
                  onSelect(p)
                  setQuery('')
                }}
              >
                {answerOptionText(p.answer)}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {selected ? (
        <button
          type="button"
          className="inline-flex min-h-6 items-center gap-1 self-start text-sm text-muted transition-colors hover:text-ink"
          onClick={() => {
            onSelect(null)
            setQuery('')
          }}
        >
          <X size={14} aria-hidden /> {S.common.clear}
        </button>
      ) : null}
    </div>
  )
}
