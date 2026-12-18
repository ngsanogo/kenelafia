import { useEffect, useRef, type ReactNode } from 'react'
import { Search } from 'lucide-react'
import type { Patient } from '@kenelafia/domain/entities'
import { formatDisplayReadableId } from '@kenelafia/domain/identity'
import type { PatientSearch } from '@/repo/patientIndex'
import { SEARCH_WELL_CLASS } from '@/ui/common/primitives'
import { formatPatientName, genderLabel, patientAgeLine } from './patientLabels'
import { MorePatientsNote, PatientSearchNote } from './PatientSearchNote'

/**
 * Find a patient: a search well, then the matches with sex, age and record number, so that a
 * mother and her newborn, who share a surname, are told apart.
 */
export function PatientPicker({
  label,
  query,
  onQuery,
  found,
  onPick,
  renderRow,
}: {
  /** The field's placeholder and accessible name. */
  label: string
  query: string
  onQuery: (q: string) => void
  /** `null`: nothing was searched yet. */
  found: PatientSearch | null
  onPick: (p: Patient) => void
  /** A line of the caller's own, where some of those found cannot be picked. */
  renderRow?: (p: Patient) => ReactNode
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    inputRef.current?.focus()
  }, [])
  return (
    <div className="flex flex-col gap-2">
      <div className={SEARCH_WELL_CLASS}>
        <Search size={16} className="shrink-0 text-muted" aria-hidden />
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder={label}
          aria-label={label}
          className="min-h-10 w-full min-w-0 bg-transparent py-2 text-base text-ink outline-none placeholder:text-muted"
        />
      </div>
      {found ? (
        <>
          <PatientSearchNote found={found} />
          <ul className="flex max-h-96 flex-col overflow-y-auto">
            {found.patients.map((p) => (
              <li key={p.id}>{renderRow ? renderRow(p) : <PickRow patient={p} onPick={onPick} />}</li>
            ))}
          </ul>
          <MorePatientsNote found={found} />
        </>
      ) : null}
    </div>
  )
}

function PickRow({ patient, onPick }: { patient: Patient; onPick: (p: Patient) => void }) {
  return (
    <button
      type="button"
      onClick={() => onPick(patient)}
      className="flex w-full flex-wrap items-baseline gap-x-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-fill"
    >
      <span className="text-sm font-semibold break-words text-ink">{formatPatientName(patient)}</span>{' '}
      <span className="text-sm text-muted">
        {genderLabel(patient.gender)}, {patientAgeLine(patient)},{' '}
        <span className="tabular-nums">
          {formatDisplayReadableId(patient.readableId, patient.provisionalIdentity)}
        </span>
      </span>
    </button>
  )
}
