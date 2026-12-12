import { useCallback, useMemo } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { Card } from '@/ui/common/primitives'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { MedicationLine } from '@kenelafia/domain/entities'
import { formatMedicationLabel } from '@kenelafia/domain/prescription'
import {
  compareUsualVsPrescribed,
  reconciliationHasSignal,
  type MedReconciliationResult,
  type UsualLineRef,
} from '@kenelafia/domain/medicationReconciliation'
import { listPatientCurrentPrescriptions } from '@/repo/prescriptions'
import { listActivePatientMedicationStatements } from '@/repo/medicationStatements'
import { externalTreatmentLabel } from '@/ui/pharmacy/medicationText'
import { useLoadable } from '@/ui/common/useLoadable'

/** A usual treatment as the panel names it: one taken outside says where it comes from. */
function usualLabel(ref: UsualLineRef): string {
  return ref.external
    ? externalTreatmentLabel({ label: ref.line.label, source: ref.external.source })
    : formatMedicationLabel(ref.line)
}

/**
 * Side-by-side of active treatments (prescribed here, or taken outside) vs the lines about to be
 * issued — advisory only. Matching is lexical; the clinician decides what to continue, change or
 * stop.
 */
export function MedReconciliationPanel({
  rt,
  patientId,
  draftLines,
  excludePrescriptionIds,
}: {
  rt: AppRuntime
  patientId: string
  draftLines: readonly MedicationLine[]
  /** e.g. the prescription being revised — still compared via the draft, not as a second usual copy. */
  excludePrescriptionIds?: readonly string[]
}) {
  const load = useCallback(async () => {
    const [prescriptions, external] = await Promise.all([
      listPatientCurrentPrescriptions(rt.db, rt.repos, patientId),
      listActivePatientMedicationStatements(rt.db, rt.repos, patientId),
    ])
    return { prescriptions, external }
  }, [rt, patientId])
  const { data: usual, loadError, reload } = useLoadable(load)

  const result = useMemo((): MedReconciliationResult | null => {
    if (usual == null) return null
    return compareUsualVsPrescribed(usual.prescriptions, draftLines, {
      excludePrescriptionIds,
      external: usual.external,
    })
  }, [usual, draftLines, excludePrescriptionIds])

  if (loadError) return <LoadErrorCard message={loadError} onRetry={() => void reload()} />
  if (usual == null || result == null) return <ListSkeleton rows={2} />
  if (!reconciliationHasSignal(result) && draftLines.length === 0) return null

  return (
    <Card
      title={S.prescription.reconTitle}
      icon={<ArrowLeftRight size={16} />}
      bodyClassName="flex flex-col gap-3"
    >
      <p className="text-sm text-muted">{S.prescription.reconHint}</p>
      <Bucket
        label={S.prescription.reconContinued}
        empty={result.continued.length === 0}
        items={result.continued.map((p) => formatMedicationLabel(p.prescribed))}
      />
      <Bucket
        label={S.prescription.reconChanged}
        empty={result.changed.length === 0}
        items={result.changed.map(
          (p) =>
            `${usualLabel(p.usual)} → ${formatMedicationLabel(p.prescribed)} (${p.usual.line.dosage} → ${p.prescribed.dosage})`,
        )}
      />
      <Bucket
        label={S.prescription.reconNew}
        empty={result.new.length === 0}
        items={result.new.map((l) => `${formatMedicationLabel(l)} — ${l.dosage}`)}
      />
      <Bucket
        label={S.prescription.reconStopped}
        empty={result.stopped.length === 0}
        items={result.stopped.map((s) =>
          s.line.dosage ? `${usualLabel(s)} — ${s.line.dosage}` : usualLabel(s),
        )}
        emphasize={result.stopped.length > 0}
      />
    </Card>
  )
}

function Bucket({
  label,
  empty,
  items,
  emphasize,
}: {
  label: string
  empty: boolean
  items: string[]
  emphasize?: boolean
}) {
  if (empty) return null
  return (
    <div className="flex flex-col gap-1">
      <p className={`text-sm font-medium ${emphasize ? 'text-alert' : 'text-ink'}`}>{label}</p>
      <ul className="list-inside list-disc text-sm text-ink">
        {items.map((text) => (
          <li key={text} className="break-words">
            {text}
          </li>
        ))}
      </ul>
    </div>
  )
}
