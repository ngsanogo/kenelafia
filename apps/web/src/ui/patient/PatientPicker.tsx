import { Search } from 'lucide-react'
import type { Patient } from '@kenelafia/domain/entities'
import { formatDisplayReadableId } from '@kenelafia/domain/identity'
import { SEARCH_WELL_CLASS } from '@/ui/common/primitives'
import { formatPatientName, genderLabel, patientAgeLine } from './patientLabels'

/**
 * Find a patient: a search well, then the matches with sex, age and record number, so that a
 * mother and her newborn, who share a surname, are told apart.
 */
export function PatientPicker({
  label,
  query,
  onQuery,
  results,
  onPick,
}: {
  /** The field's placeholder and accessible name. */
  label: string
  query: string
  onQuery: (q: string) => void
  results: Patient[]
  onPick: (p: Patient) => void
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className={SEARCH_WELL_CLASS}>
        <Search size={16} className="shrink-0 text-muted" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder={label}
          aria-label={label}
          autoFocus
          className="min-h-10 w-full min-w-0 bg-transparent py-2 text-base text-ink outline-none placeholder:text-muted"
        />
      </div>
      {results.length > 0 ? (
        <ul className="flex flex-col">
          {results.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => onPick(p)}
                className="flex w-full flex-wrap items-baseline gap-x-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-fill"
              >
                <span className="text-sm font-semibold break-words text-ink">
                  {formatPatientName(p)}
                </span>{' '}
                <span className="text-sm text-muted">
                  {genderLabel(p.gender)}, {patientAgeLine(p)},{' '}
                  <span className="tabular-nums">
                    {formatDisplayReadableId(p.readableId, p.provisionalIdentity)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
