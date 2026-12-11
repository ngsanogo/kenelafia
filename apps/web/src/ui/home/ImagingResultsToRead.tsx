import { useCallback } from 'react'
import { ScanLine } from 'lucide-react'
import type { ImagingOrder } from '@kenelafia/domain/entities'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { Card } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { acknowledgeImagingReport, listImagingReportsToRead } from '@/repo/imaging'
import { hydratePatientsById } from '@/ui/common/hydratePatients'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'
import { ImagingReportSignature } from '@/ui/imaging/ImagingReportSignature'
import { ImagingReading } from '@/ui/imaging/ImagingReading'
import { modalityLabel } from '@/ui/imaging/imagingLabels'

/**
 * Home: the signed imaging reports of exams this person ordered, until they are read. Shows nothing
 * when there is none, so the home screen of a prescriber with nothing to read is unchanged; a read
 * that fails is shown, never taken for "nothing to read".
 */
export function ImagingResultsToRead({
  rt,
  session,
  onOpenPatient,
}: {
  rt: AppRuntime
  session: Session
  onOpenPatient: (patientId: string) => void
}) {
  const load = useCallback(async () => {
    const orders = await listImagingReportsToRead(rt.db, rt.repos, session.ctx.userId)
    const patients = await hydratePatientsById(
      (id) => rt.repos.patients.get(id),
      orders.map((o) => o.patientId),
    )
    return { orders, patients }
  }, [rt, session])
  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.errors.generic })
  // A report signed on another workstation lands here within one sync cycle.
  useRefreshOnSyncApplied(reload)

  const acknowledge = useCallback(
    async (order: ImagingOrder) => {
      await acknowledgeImagingReport(rt.db, rt.repos, order.id, session.ctx)
      await reload()
    },
    [rt, session, reload],
  )

  if (loadError) {
    return (
      <LoadErrorCard title={S.imaging.toRead.title} message={loadError} onRetry={() => void reload()} />
    )
  }
  if (!data || data.orders.length === 0) return null

  return (
    <Card
      title={S.imaging.toRead.title}
      icon={<ScanLine size={16} aria-hidden />}
      description={S.imaging.toRead.hint}
    >
      <ul className="flex flex-col divide-y divide-line">
        {data.orders.map((order) => {
          const patient = data.patients.get(order.patientId)
          return (
            <li key={order.id} className="flex flex-col gap-1 py-3">
              <button
                type="button"
                onClick={() => onOpenPatient(order.patientId)}
                className="self-start text-left text-sm font-semibold break-words text-ink underline-offset-2 hover:underline"
              >
                {patient ? formatPatientName(patient) : S.agenda.unknownPatient}
              </button>
              <p className="text-sm text-muted">
                {modalityLabel(order.modality)}
                {order.bodySite ? ` — ${order.bodySite}` : ''}
              </p>
              {order.reportConclusion ? (
                <p className="text-sm font-semibold whitespace-pre-wrap text-ink">
                  {order.reportConclusion}
                </p>
              ) : null}
              <ImagingReportSignature order={order} />
              <ImagingReading order={order} onAcknowledge={acknowledge} />
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
