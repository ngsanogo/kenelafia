import { useCallback, useState } from 'react'
import { Baby } from 'lucide-react'
import { Button, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { useLoadable } from '@/ui/common/useLoadable'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { Delivery, Patient } from '@kenelafia/domain/entities'
import { listActiveLabors } from '@/repo/deliveries'
import { hydratePatientsById } from '@/ui/common/hydratePatients'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { QueueBody } from '@/ui/common/QueueBody'
import { OpenLaborForm } from '@/ui/delivery/OpenLaborForm'
import { CompleteDeliveryForm } from '@/ui/delivery/CompleteDeliveryForm'
import { PartogramPanel } from '@/ui/delivery/PartogramPanel'
import { DoneNote, LINK_CLASS } from '@/ui/patient/registerParts'
import { DeliveryStatus } from './DeliveryStatus'

type Mode =
  | 'list'
  | 'open-labor'
  | { kind: 'complete'; delivery: Delivery }
  | { kind: 'partogram'; delivery: Delivery }

/**
 * Labour-ward board — women currently in labour, longest-labouring first, one line each.
 *
 * `listActiveLabors` was indexed for this board (`[del+status]`) and never had a caller. Completing
 * a birth from here is the bedside path; the patient chart holds the history. Opening a labour is
 * what the midwife comes to this screen for, so it is the board's one primary action.
 */
export function LabourWardBoard({
  rt,
  session,
  onOpenPatient,
  onBack,
}: {
  rt: AppRuntime
  session: Session
  onOpenPatient: (id: string) => void
  onBack: () => void
}) {
  const [mode, setMode] = useState<Mode>('list')
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    const rows = await listActiveLabors(rt.db, rt.repos)
    const patients = await hydratePatientsById(
      (id) => rt.repos.patients.get(id),
      rows.map((d) => d.patientId),
    )
    return { pending: rows, patients }
  }, [rt])
  // A failed read is an alert, never "no woman in labour".
  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.errors.generic })
  useRefreshOnSyncApplied(reload)
  const pending = data?.pending ?? null
  const patients = data?.patients ?? new Map<string, Patient>()

  const name = (id: string) => {
    const p = patients.get(id)
    return p ? formatPatientName(p) : id.slice(0, 8)
  }

  const canWrite = sessionCan(session, 'clinical:write')

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="flex items-center gap-2 text-xl font-semibold text-ink">
            <Baby size={24} className="shrink-0 text-muted" aria-hidden />
            {S.delivery.wardTitle}
          </h1>
          <p className="text-sm text-muted">{S.delivery.wardHint}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onPress={onBack}>
            {S.common.back}
          </Button>
          {canWrite && mode === 'list' ? (
            <Button
              variant="primary"
              onPress={() => {
                setNotice(null)
                setMode('open-labor')
              }}
            >
              {S.delivery.openLabor}
            </Button>
          ) : null}
        </div>
      </div>

      {notice ? <DoneNote>{notice}</DoneNote> : null}

      {mode === 'open-labor' ? (
        <OpenLaborForm
          rt={rt}
          ctx={session.ctx}
          onCancel={() => setMode('list')}
          onOpened={(pname) => {
            setMode('list')
            setNotice(fmt(S.delivery.openLaborDone, { name: pname }))
            void reload()
          }}
        />
      ) : typeof mode === 'object' && mode.kind === 'complete' ? (
        <CompleteDeliveryForm
          rt={rt}
          ctx={session.ctx}
          delivery={mode.delivery}
          patientName={name(mode.delivery.patientId)}
          onCancel={() => setMode('list')}
          onCompleted={() => {
            setMode('list')
            setNotice(S.delivery.completeDone)
            void reload()
          }}
        />
      ) : typeof mode === 'object' && mode.kind === 'partogram' ? (
        <PartogramPanel
          rt={rt}
          session={session}
          delivery={mode.delivery}
          patientName={name(mode.delivery.patientId)}
          onBack={() => setMode('list')}
          onChanged={(d) => setMode({ kind: 'partogram', delivery: d })}
        />
      ) : null}

      {mode === 'list' ? (
        <QueueBody
          loading={pending == null}
          empty={(pending?.length ?? 0) === 0}
          emptyMessage={S.delivery.wardEmpty}
          loadError={loadError}
        >
          <Table caption={S.delivery.wardTitle} captionHidden>
            <thead>
              <tr>
                <th className={TH_CLASS}>{S.delivery.colPatient}</th>
                <th className={TH_CLASS}>{S.common.columnStatus}</th>
                {canWrite ? (
                  <th className={TH_CLASS}>
                    <span className="sr-only">{S.common.columnActions}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {(pending ?? []).map((d) => (
                <tr key={d.id} className={TR_CLASS}>
                  <td className={TD_CLASS}>
                    <button
                      type="button"
                      onClick={() => onOpenPatient(d.patientId)}
                      className={`${LINK_CLASS} text-base font-semibold`}
                    >
                      {name(d.patientId)}
                    </button>
                  </td>
                  <td className={TD_CLASS}>
                    <DeliveryStatus delivery={d} />
                  </td>
                  {canWrite ? (
                    <td className={`${TD_CLASS} text-right`}>
                      {/* The board is read at the bedside too: on a phone the label wraps rather
                          than pushing the line wider than the screen. */}
                      <div className="flex flex-wrap justify-end gap-1">
                        <Button
                          variant="quiet"
                          className="-my-2 sm:whitespace-nowrap"
                          onPress={() => setMode({ kind: 'partogram', delivery: d })}
                        >
                          {S.delivery.partogram}
                        </Button>
                        <Button
                          variant="quiet"
                          className="-my-2 sm:whitespace-nowrap"
                          onPress={() => setMode({ kind: 'complete', delivery: d })}
                        >
                          {S.delivery.complete}
                        </Button>
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </Table>
        </QueueBody>
      ) : null}
    </div>
  )
}
