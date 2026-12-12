import { S } from '@/i18n'
import type { PatientSearch } from '@/repo/patientIndex'

/**
 * What the list under a search box does not say by itself: nobody has every word typed, so these are
 * near names; or nobody was found at all.
 */
export function PatientSearchNote({ found }: { found: PatientSearch }) {
  if (found.patients.length === 0) {
    return (
      <p role="status" className="text-sm text-muted">
        {S.patient.emptySearch}
      </p>
    )
  }
  if (!found.closest) return null
  return (
    <p role="status" className="text-sm font-semibold text-warn">
      {S.patient.searchClosest}
    </p>
  )
}

/** Under a short list: the person looked for may be one of those it does not show. */
export function MorePatientsNote({ found }: { found: PatientSearch }) {
  return found.more ? <p className="text-sm text-muted">{S.patient.searchMore}</p> : null
}
