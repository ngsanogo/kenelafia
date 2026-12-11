import { useCallback } from 'react'
import type { ImagingOrder } from '@kenelafia/domain/entities'
import { Circle, CircleCheck, CircleDot, CircleX } from 'lucide-react'
import type { ImagingOrderStatus } from '@kenelafia/domain/entities'
import { Card, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import { acknowledgeImagingReport, listPatientImagingOrders } from '@/repo/imaging'
import { sessionCan, type Session } from '@/auth/session'
import { ImagingReading } from '@/ui/imaging/ImagingReading'
import { ImagingReportSignature } from '@/ui/imaging/ImagingReportSignature'
import { imagingStatusLabel, modalityLabel } from '@/ui/imaging/imagingLabels'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { StatusMark } from './registerParts'

const STATUS_ICON: Record<ImagingOrderStatus, typeof Circle> = {
  requested: Circle,
  acquired: CircleDot,
  reported: CircleCheck,
  cancelled: CircleX,
}

/**
 * Patient chart: imaging history and signed radiology reports (read-only), merged aliases included.
 *
 * The Imaging module screen only shows the pending worklist plus the most recently reported exams
 * site-wide, so an older signed report is reachable only from the patient it belongs to.
 */
export function PatientImagingPanel({
  rt,
  session,
  patientId,
}: {
  rt: AppRuntime
  session: Session
  patientId: string
}) {
  const loadImagingOrders = useCallback(
    () => listPatientImagingOrders(rt.db, rt.repos, patientId),
    [rt, patientId],
  )
  // Never silently empty: an unreadable history and an absent one would look identical otherwise.
  const { data: orders, loadError, reload } = useLoadable(loadImagingOrders)
  const acknowledge = useCallback(
    async (order: ImagingOrder) => {
      await acknowledgeImagingReport(rt.db, rt.repos, order.id, session.ctx)
      await reload()
    },
    [rt, session, reload],
  )
  const canAcknowledge = sessionCan(session, 'imaging:write')

  if (loadError) return <LoadErrorCard message={loadError} onRetry={() => void reload()} />
  if (orders == null) return <ListSkeleton rows={3} />

  if (orders.length === 0) {
    return (
      <Card>
        <p className="text-sm text-muted">{S.patient.imagingEmpty}</p>
      </Card>
    )
  }

  // One line per exam; a signed report is read in place, under the exam it answers.
  return (
    <Card>
      <Table caption={S.patient.tabImaging} captionHidden>
        <thead>
          <tr>
            <th className={TH_CLASS}>{S.common.columnDate}</th>
            <th className={TH_CLASS}>{S.patient.imagingColExam}</th>
            <th className={TH_CLASS}>{S.common.columnStatus}</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr key={order.id} className={TR_CLASS}>
              <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted`}>
                {formatRecordedDate(order.orderedAt)}
              </td>
              <td className={TD_CLASS}>
                <p>
                  <span className="font-medium text-ink">{modalityLabel(order.modality)}</span>
                  {order.bodySite ? <span className="text-muted"> — {order.bodySite}</span> : null}
                </p>
                {order.indication ? <p className="text-muted">{order.indication}</p> : null}
                {order.status === 'reported' ? (
                  <div className="mt-2 flex max-w-2xl flex-col gap-1">
                    {order.reportFindings ? (
                      <p className="whitespace-pre-wrap text-ink">{order.reportFindings}</p>
                    ) : null}
                    {order.reportConclusion ? (
                      <p className="whitespace-pre-wrap font-semibold text-ink">
                        {order.reportConclusion}
                      </p>
                    ) : null}
                    <ImagingReportSignature order={order} />
                    <ImagingReading
                      order={order}
                      onAcknowledge={canAcknowledge ? acknowledge : undefined}
                    />
                  </div>
                ) : null}
              </td>
              <td className={TD_CLASS}>
                <StatusMark
                  icon={STATUS_ICON[order.status]}
                  tone={order.status === 'reported' ? 'ink' : 'muted'}
                >
                  {imagingStatusLabel(order.status)}
                </StatusMark>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  )
}
