import { useMemo, useState } from 'react'
import { GitMerge } from 'lucide-react'
import { Button, Card } from '@/ui/common/primitives'
import { formatPatientName } from './patientLabels'
import { formatDisplayReadableId } from '@kenelafia/domain/identity'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { Patient } from '@kenelafia/domain/entities'
import { mergePatients } from '@/repo/patients'
import { PatientMergeError } from '@kenelafia/domain/errors'
import { userFacingError } from '@/ui/common/errorMessage'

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

/** Non-destructive record merge. */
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
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // In-memory deduplication, synchronous on the already decrypted index: the candidate list is
  // derived, not loaded via an effect, so the duplicate warning never appears a frame late.
  const candidates = useMemo(
    () =>
      rt.patientIndex.findDuplicates({
        family: patient.family,
        given: patient.given,
        birthDate: patient.birthDate,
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
        {candidates.slice(0, 5).map(({ patient: dup, match }) => (
          <li
            key={dup.id}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2 text-sm"
          >
            <span className="min-w-0 break-words">
              <span className="font-semibold text-ink">{formatPatientName(dup)}</span>
              <span className="ml-2 text-muted tabular-nums">
                {formatDisplayReadableId(dup.readableId, dup.provisionalIdentity)}
              </span>
              <span className="ml-2 text-muted">
                {match.level === 'exact' ? S.patient.dupScoreExact : S.patient.dupScoreLikely}
              </span>
            </span>
            <Button isDisabled={busy} onPress={() => void mergeInto(patient.id, dup.id)}>
              {S.patient.mergeInto}
            </Button>
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-alert">
          {error}
        </p>
      ) : null}
    </Card>
  )
}
