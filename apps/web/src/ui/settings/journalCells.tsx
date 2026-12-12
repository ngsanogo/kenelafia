import { useCallback } from 'react'
import type { AccessAuditEntry } from '@kenelafia/api-contract'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { listActiveUsers, listInactiveUsers, sessionCan } from '@/auth/session'
import { journalPatientNames } from '@/repo/accessLogPatients'
import { S, fmt } from '@/i18n'
import { recordKindLabel } from '@/ui/common/recordKindLabel'
import { useLoadable } from '@/ui/common/useLoadable'

/**
 * The names a reader of the central journal may see: the staff, closed accounts included (the
 * journal outlives the account of the person it names), and the patients, for a reader who may read
 * them. The journal itself holds ids only.
 */
export function useJournalNames(rt: AppRuntime, session: Session, canRead: boolean) {
  const loadStaff = useCallback(async () => {
    if (!canRead) return []
    const [active, closed] = await Promise.all([listActiveUsers(rt), listInactiveUsers(rt)])
    return [...active, ...closed]
  }, [canRead, rt])
  const { data: staffRows, loadError: staffError } = useLoadable(loadStaff)
  const staff = staffRows ?? []

  const namesPatients = canRead && sessionCan(session, 'patient:read')
  const loadPatientNames = useCallback(
    async () =>
      namesPatients ? journalPatientNames(rt.db, rt.repos, rt.patientIndex) : () => undefined,
    [namesPatients, rt],
  )
  const { data: patientNameOf, loadError: patientsError } = useLoadable(loadPatientNames)

  const personName = (id: string) => staff.find((u) => u.id === id)?.name ?? id
  return { staff, personName, patientNameOf, namesFailed: Boolean(staffError || patientsError) }
}

/**
 * Who acted. Only an attested entry names its author outright: otherwise the author is what the
 * workstation declared, and a mismatch names the person who was signed in first, so that a
 * colleague is not taken for the one who opened the record.
 */
export function JournalPerson({
  entry,
  nameOf,
}: {
  entry: AccessAuditEntry
  nameOf: (id: string) => string
}) {
  const T = S.settings.accessAttestation
  if (entry.actorKind === 'system') return <>{T.personSystem}</>
  if (entry.attested === 'attested') return <>{nameOf(entry.userId)}</>
  return (
    <>
      {entry.attested === 'mismatch' && entry.authoritativeUserId ? (
        <p>{fmt(T.personSignedIn, { name: nameOf(entry.authoritativeUserId) })}</p>
      ) : null}
      <p className="text-muted">{fmt(T.personDeclared, { name: nameOf(entry.userId) })}</p>
    </>
  )
}

/** What was read or written: the patient when they can be named, otherwise the kind and the id. */
export function JournalRecord({
  entry,
  patientName,
}: {
  entry: AccessAuditEntry
  patientName: string | undefined
}) {
  const record =
    patientName ??
    [entry.targetType && recordKindLabel(entry.targetType), entry.targetId].filter(Boolean).join(' · ')
  return (
    <>
      <p className="text-ink">{record}</p>
      {entry.changedFields && entry.changedFields.length > 0 ? (
        <p className="text-muted">{entry.changedFields.join(', ')}</p>
      ) : null}
    </>
  )
}
