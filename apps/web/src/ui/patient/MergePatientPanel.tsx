import { useMemo, useState } from 'react'
import { GitMerge } from 'lucide-react'
import { Button, Card } from '@/ui/common/primitives'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { useLoadMore } from '@/ui/common/useLoadMore'
import { DuplicateMatch } from './DuplicateMatch'
import { formatPatientName, genderLabel, patientAgeLine } from './patientLabels'
import { formatDisplayReadableId } from '@kenelafia/domain/identity'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { Patient } from '@kenelafia/domain/entities'
import { mergePatients } from '@/repo/patients'
import { PatientMergeError } from '@kenelafia/domain/errors'
import { userFacingError } from '@/ui/common/errorMessage'
import { disagreementText, mergeDisagreements } from './mergeDisagreements'
import { useCurrency } from '@/ui/common/money'

function mergeErrorMessage(e: unknown): string {
  if (e instanceof PatientMergeError) {
    switch (e.reason) {
      case 'self':
        return S.patient.mergeErrorSelf
      case 'primary-not-found':
        return S.patient.mergeErrorPrimaryMissing
      case 'secondary-not-found':
        return S.patient.mergeErrorSecondaryMissing
      case 'secondary-already-merged':
        return S.patient.mergeErrorSecondaryMerged
      case 'secondary-deleted':
        return S.patient.mergeErrorSecondaryDeleted
      case 'cycle':
        return S.patient.mergeErrorCycle
      default:
        return S.patient.mergeErrorGeneric
    }
  }
  return userFacingError(e, S.patient.mergeErrorGeneric)
}

const nameAndNumber = (p: Patient): string =>
  `${formatPatientName(p)} (${formatDisplayReadableId(p.readableId, p.provisionalIdentity)})`

/** What the merge does, to whom, and where the two forms contradict each other. */
function MergeQuestion({ survivor, duplicate }: { survivor: Patient; duplicate: Patient }) {
  const disagreements = mergeDisagreements(survivor, duplicate, useCurrency())
  return (
    <div className="flex flex-col gap-4">
      <p>
        {fmt(S.patient.mergeConfirmMessage, {
          duplicate: nameAndNumber(duplicate),
          survivor: nameAndNumber(survivor),
        })}
      </p>
      {disagreements.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="font-semibold text-alert">{S.patient.mergeDisagreement}</p>
          <ul className="flex list-disc flex-col gap-1 pl-4">
            {disagreements.map((d) => (
              <li key={d.field}>{disagreementText(d)}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

/** Merges a likely duplicate into the record on screen. Nothing undoes it: the person is asked first. */
export function MergePatientPanel({
  rt,
  session,
  patient,
  onMerged,
  className = '',
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
  onMerged: () => void
  className?: string
}) {
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { limit, loadMore } = useLoadMore(5)

  // In-memory deduplication, synchronous on the already decrypted index: the candidate list is
  // derived, not loaded via an effect, so the duplicate warning never appears a frame late.
  const candidates = useMemo(
    () =>
      rt.patientIndex.findDuplicates({
        family: patient.family,
        given: patient.given,
        birthDate: patient.birthDate,
        birthDatePrecision: patient.birthDatePrecision,
        gender: patient.gender,
        phone: patient.phone,
        excludeId: patient.id,
      }),
    [rt, patient],
  )

  if (!sessionCan(session, 'patient:merge')) return null
  if (patient.mergedInto) return null
  if (candidates.length === 0) return null

  async function mergeInto(survivorId: string, duplicateId: string) {
    setBusy(true)
    setError(null)
    try {
      // Read again, whole: the question must say what the two forms hold now.
      const [kept, absorbed] = await Promise.all([
        rt.repos.patients.get(survivorId),
        rt.repos.patients.get(duplicateId),
      ])
      if (kept && absorbed) {
        const agreed = await confirm({
          title: S.patient.mergeConfirmTitle,
          message: <MergeQuestion survivor={kept} duplicate={absorbed} />,
          confirmLabel: S.patient.mergeConfirmAction,
          danger: true,
        })
        if (!agreed) return
      }
      // A record gone meanwhile is refused below, under its own name.
      const merged = await mergePatients(rt.db, rt.repos, survivorId, duplicateId, session.ctx, {
        actor: {
          siteId: session.ctx.siteId,
          deviceId: session.ctx.deviceId,
          userId: session.ctx.userId,
          userName: session.user.name,
          role: session.ctx.role,
        },
      })
      // Secondary is tombstoned (`del === 1`) → in-memory index removes it (no longer offered/searched).
      rt.patientIndex.apply(merged)
      // The merge may have unioned the duplicate's identifiers onto the survivor; re-apply the
      // survivor so that number is searchable at once, not only after the next index rebuild.
      const survivor = await rt.repos.patients.get(survivorId)
      if (survivor) rt.patientIndex.apply(survivor)
      onMerged()
    } catch (e) {
      setError(mergeErrorMessage(e))
    } finally {
      // Also after a merge: the same chart may have a second duplicate to absorb.
      setBusy(false)
    }
  }

  return (
    <Card
      className={className}
      icon={<GitMerge size={16} aria-hidden />}
      title={S.patient.mergeTitle}
      description={S.patient.mergeExplain}
    >
      <ul className="flex flex-col">
        {candidates.slice(0, limit).map(({ patient: dup, match }) => (
          <li
            key={dup.id}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2 text-sm"
          >
            <div className="min-w-0 flex-1 break-words">
              <p>
                <span className="font-semibold text-ink">{formatPatientName(dup)}</span>
                <span className="ml-2 text-muted">
                  {genderLabel(dup.gender)}, {patientAgeLine(dup)},{' '}
                  <span className="tabular-nums">
                    {formatDisplayReadableId(dup.readableId, dup.provisionalIdentity)}
                  </span>
                </span>
              </p>
              <DuplicateMatch match={match} />
            </div>
            <Button isDisabled={busy} onPress={() => void mergeInto(patient.id, dup.id)}>
              {S.patient.mergeInto}
            </Button>
          </li>
        ))}
      </ul>
      {candidates.length > limit ? (
        <Button variant="quiet" onPress={loadMore}>
          {S.common.loadMore}
        </Button>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-sm text-alert">
          {error}
        </p>
      ) : null}
    </Card>
  )
}
