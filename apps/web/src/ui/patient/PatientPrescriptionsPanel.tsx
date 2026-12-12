import { useCallback } from 'react'
import { CircleCheck, CircleDot, CircleX, Repeat, Replace, ScrollText } from 'lucide-react'
import { Button, Card, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Prescription } from '@kenelafia/domain/entities'
import {
  formatMedicationLabel,
  prescriptionStanding,
  supersededPrescriptionIds,
  type PrescriptionStanding,
} from '@kenelafia/domain/prescription'
import { nowIso } from '@/core/clock'
import { listPatientPrescriptions, verifyPrescriptionSeal } from '@/repo/prescriptions'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { SealStatusBadge } from '@/ui/common/SealStatusBadge'
import { medicationDetails, prescriptionStandingLabel } from './prescriptionText'
import { StatusMark } from './registerParts'

const STANDING_ICON = {
  ongoing: CircleDot,
  ended: CircleCheck,
  dispensed: CircleCheck,
  cancelled: CircleX,
  superseded: Replace,
}

function Standing({ standing }: { standing: PrescriptionStanding }) {
  return (
    <StatusMark icon={STANDING_ICON[standing]} tone={standing === 'ongoing' ? undefined : 'muted'}>
      {prescriptionStandingLabel(standing)}
    </StatusMark>
  )
}

/** Chart prescription history with revise supersession, seal status, and optional renew. */
export function PatientPrescriptionsPanel({
  rt,
  patientId,
  onRenew,
}: {
  rt: AppRuntime
  patientId: string
  onRenew?: (prescription: Prescription) => void
}) {
  const loadPrescriptions = useCallback(async () => {
    const rows = await listPatientPrescriptions(rt.db, rt.repos, patientId)
    const sealEntries = await Promise.all(
      rows.map(async (rx) => [rx.id, await verifyPrescriptionSeal(rx)] as const),
    )
    return { rows, seals: new Map(sealEntries) }
  }, [rt, patientId])
  const { data, loadError, reload } = useLoadable(loadPrescriptions)
  const rows = data?.rows
  const seals = data?.seals ?? new Map<string, boolean>()

  if (loadError) return <LoadErrorCard message={loadError} onRetry={() => void reload()} />
  if (rows == null) return <ListSkeleton rows={3} />
  if (rows.length === 0) {
    return (
      <Card title={S.patient.prescriptionsTitle} icon={<ScrollText size={16} />}>
        <p className="text-sm text-muted">{S.patient.prescriptionsEmpty}</p>
      </Card>
    )
  }

  const supersededIds = supersededPrescriptionIds(rows)
  const now = nowIso()

  return (
    <Card title={S.patient.prescriptionsTitle} icon={<ScrollText size={16} />}>
      <Table caption={S.patient.prescriptionsTitle} captionHidden>
        <thead>
          <tr>
            <th className={TH_CLASS}>{S.common.columnDate}</th>
            <th className={TH_CLASS}>{S.prescription.linesTitle}</th>
            <th className={TH_CLASS}>{S.prescription.colSeal}</th>
            <th className={TH_CLASS}>{S.common.columnStatus}</th>
            {onRenew ? (
              <th className={TH_CLASS}>
                <span className="sr-only">{S.common.actions}</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((rx) => {
            const superseded = supersededIds.has(rx.id)
            return (
              <tr key={rx.id} className={TR_CLASS}>
                <td className={`${TD_CLASS} whitespace-nowrap tabular-nums`}>
                  <span className={superseded ? 'text-muted' : 'font-medium text-ink'}>
                    {formatRecordedDate(rx.prescribedAt)}
                  </span>
                  {rx.supersedes ? (
                    <span className="block text-xs text-muted">{S.prescription.revisionBadge}</span>
                  ) : null}
                </td>
                <td className={TD_CLASS}>
                  <ul className="flex flex-col gap-1">
                    {rx.lines.map((line, i) => (
                      <li key={i}>
                        <span className={superseded ? 'text-muted' : 'text-ink'}>
                          {formatMedicationLabel(line)}
                        </span>
                        {line.dosage ? <span className="text-muted"> — {line.dosage}</span> : null}
                        {medicationDetails(line) ? (
                          <span className="block text-sm text-muted">{medicationDetails(line)}</span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  {rx.notes ? <p className="mt-1 text-xs text-muted">{rx.notes}</p> : null}
                </td>
                <td className={TD_CLASS}>
                  <SealStatusBadge
                    intact={seals.get(rx.id) === true}
                    intactLabel={S.prescription.sealIntact}
                    brokenLabel={S.prescription.sealBroken}
                  />
                </td>
                <td className={TD_CLASS}>
                  <Standing standing={prescriptionStanding(rx, superseded, now)} />
                </td>
                {onRenew ? (
                  <td className={`${TD_CLASS} text-right`}>
                    {!superseded && rx.status !== 'cancelled' && seals.get(rx.id) === true ? (
                      <Button variant="quiet" onPress={() => onRenew(rx)}>
                        <Repeat size={16} aria-hidden /> {S.prescription.renew}
                      </Button>
                    ) : null}
                  </td>
                ) : null}
              </tr>
            )
          })}
        </tbody>
      </Table>
    </Card>
  )
}
