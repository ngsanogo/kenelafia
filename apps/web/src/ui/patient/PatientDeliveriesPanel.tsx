import { useCallback, useState } from 'react'
import { Baby } from 'lucide-react'
import { Button, Card, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { BirthRecord, Delivery, Patient } from '@kenelafia/domain/entities'
import { listPatientDeliveries } from '@/repo/deliveries'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'
import { formatPatientName, genderLabel } from '@/ui/patient/patientLabels'
import {
  birthOutcomeLabel,
  deliveryModeLabel,
  laborOnsetLabel,
  perinealTearLabel,
  placentaDeliveryLabel,
} from '@/ui/delivery/deliveryLabels'
import { OpenLaborForm } from '@/ui/delivery/OpenLaborForm'
import { CompleteDeliveryForm } from '@/ui/delivery/CompleteDeliveryForm'
import { RegisterNewbornForm, newbornNotice } from '@/ui/delivery/RegisterNewbornForm'
import { PartogramPanel } from '@/ui/delivery/PartogramPanel'
import { DeliveryStatus } from '@/ui/delivery/DeliveryStatus'
import { DoneNote, ROW_ACTION_CLASS } from './registerParts'

type Mode =
  | 'list'
  | 'open-labor'
  | { kind: 'complete'; delivery: Delivery }
  | { kind: 'partogram'; delivery: Delivery }
  | { kind: 'register'; delivery: Delivery; birth: BirthRecord }

/** Chart UI for labour, birth and newborn registration. */
export function PatientDeliveriesPanel({
  rt,
  session,
  patient,
  onOpenPatient,
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
  onOpenPatient?: (id: string) => void
}) {
  const loadDeliveries = useCallback(
    () => listPatientDeliveries(rt.db, rt.repos, patient.id),
    [rt, patient.id],
  )
  const { data: rows, loadError, reload } = useLoadable(loadDeliveries)
  const [mode, setMode] = useState<Mode>('list')
  const [notice, setNotice] = useState<string | null>(null)

  useRefreshOnSyncApplied(reload)

  const canWrite = sessionCan(session, 'clinical:write')
  const canRegister = sessionCan(session, 'patient:write')
  const inLabor = rows?.find((d) => d.status === 'in-labor')

  if (loadError) return <LoadErrorCard message={loadError} onRetry={() => void reload()} />
  if (rows == null) return <ListSkeleton rows={3} />

  if (mode === 'open-labor') {
    return (
      <OpenLaborForm
        rt={rt}
        ctx={session.ctx}
        patient={patient}
        onCancel={() => setMode('list')}
        onOpened={(name) => {
          setMode('list')
          setNotice(fmt(S.delivery.openLaborDone, { name }))
          void reload()
        }}
      />
    )
  }

  if (typeof mode === 'object' && mode.kind === 'complete') {
    return (
      <CompleteDeliveryForm
        rt={rt}
        ctx={session.ctx}
        delivery={mode.delivery}
        patientName={formatPatientName(patient)}
        onCancel={() => setMode('list')}
        onCompleted={() => {
          setMode('list')
          setNotice(S.delivery.completeDone)
          void reload()
        }}
      />
    )
  }

  if (typeof mode === 'object' && mode.kind === 'partogram') {
    return (
      <PartogramPanel
        rt={rt}
        session={session}
        delivery={mode.delivery}
        patientName={formatPatientName(patient)}
        onBack={() => {
          setMode('list')
          void reload()
        }}
        onChanged={(d) => setMode({ kind: 'partogram', delivery: d })}
      />
    )
  }

  if (typeof mode === 'object' && mode.kind === 'register') {
    return (
      <RegisterNewbornForm
        rt={rt}
        ctx={session.ctx}
        delivery={mode.delivery}
        birth={mode.birth}
        mother={patient}
        onCancel={() => setMode('list')}
        onRegistered={(newborn) => {
          setMode('list')
          setNotice(newbornNotice(newborn))
          void reload()
        }}
      />
    )
  }

  return (
    <Card
      title={S.delivery.panelTitle}
      icon={<Baby size={16} />}
      description={S.delivery.panelHint}
      action={
        canWrite && !inLabor ? (
          <Button variant="secondary" onPress={() => setMode('open-labor')}>
            {S.delivery.openLabor}
          </Button>
        ) : null
      }
      bodyClassName="flex flex-col gap-4"
    >
      {notice ? <DoneNote>{notice}</DoneNote> : null}

      {rows.length === 0 ? (
        <p className="text-sm text-muted">{S.delivery.empty}</p>
      ) : (
        <Table caption={S.delivery.panelTitle} captionHidden>
          <thead>
            <tr>
              <th className={TH_CLASS}>{S.common.columnDate}</th>
              <th className={TH_CLASS}>{S.common.columnStatus}</th>
              <th className={TH_CLASS}>{S.delivery.colCourse}</th>
              <th className={TH_CLASS}>
                <span className="sr-only">{S.common.columnActions}</span>
              </th>
            </tr>
          </thead>
          {rows.map((d) => (
            <tbody key={d.id}>
              <tr className={TR_CLASS}>
                <td className={`${TD_CLASS} whitespace-nowrap tabular-nums font-medium text-ink`}>
                  {formatRecordedDate(d.deliveredAt ?? d.laborOnsetAt ?? '')}
                </td>
                <td className={TD_CLASS}>
                  <DeliveryStatus delivery={d} />
                </td>
                <td className={`${TD_CLASS} text-muted`}>
                  {[
                    d.laborOnset ? laborOnsetLabel(d.laborOnset) : null,
                    deliveryModeLabel(d.deliveryMode),
                    d.placentaDelivery ? placentaDeliveryLabel(d.placentaDelivery) : null,
                    d.perinealTear ? perinealTearLabel(d.perinealTear) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </td>
                <td className={`${TD_CLASS} text-right`}>
                  {canWrite && d.status === 'in-labor' ? (
                    <div className="flex flex-wrap justify-end gap-1">
                      <Button
                        variant="quiet"
                        className={ROW_ACTION_CLASS}
                        onPress={() => setMode({ kind: 'partogram', delivery: d })}
                      >
                        {S.delivery.partogram}
                      </Button>
                      <Button
                        variant="quiet"
                        className={ROW_ACTION_CLASS}
                        onPress={() => setMode({ kind: 'complete', delivery: d })}
                      >
                        {S.delivery.complete}
                      </Button>
                    </div>
                  ) : d.status === 'completed' ? (
                    <Button
                      variant="quiet"
                      className={ROW_ACTION_CLASS}
                      onPress={() => setMode({ kind: 'partogram', delivery: d })}
                    >
                      {S.delivery.partogram}
                    </Button>
                  ) : null}
                </td>
              </tr>
              {(d.births ?? []).map((b) => (
                <BirthRow
                  key={b.order}
                  birth={b}
                  canRegister={canRegister && d.status === 'completed'}
                  onRegister={() => setMode({ kind: 'register', delivery: d, birth: b })}
                  onOpenPatient={onOpenPatient}
                />
              ))}
            </tbody>
          ))}
        </Table>
      )}
    </Card>
  )
}

function BirthRow({
  birth,
  canRegister,
  onRegister,
  onOpenPatient,
}: {
  birth: BirthRecord
  canRegister: boolean
  onRegister: () => void
  onOpenPatient?: (id: string) => void
}) {
  const bits = [
    birthOutcomeLabel(birth.outcome),
    birth.sex ? genderLabel(birth.sex) : null,
    birth.birthWeightGrams != null ? `${birth.birthWeightGrams} g` : null,
    birth.apgar1 != null
      ? fmt(S.delivery.apgarSummary, {
          a1: birth.apgar1,
          a5: birth.apgar5 ?? '—',
          a10: birth.apgar10 ?? '—',
        })
      : null,
  ].filter(Boolean)

  return (
    <tr className={TR_CLASS}>
      <td colSpan={2} className={TD_CLASS}>
        <span className="pl-6 text-ink">{fmt(S.delivery.birthN, { n: birth.order })}</span>
      </td>
      <td className={`${TD_CLASS} tabular-nums text-ink`}>{bits.join(' · ')}</td>
      <td className={`${TD_CLASS} text-right`}>
        {birth.newbornPatientId && onOpenPatient ? (
          <Button
            variant="quiet"
            className={ROW_ACTION_CLASS}
            onPress={() => onOpenPatient(birth.newbornPatientId!)}
          >
            {S.delivery.openNewborn}
          </Button>
        ) : null}
        {canRegister && birth.outcome === 'live-birth' && !birth.newbornPatientId ? (
          <Button variant="quiet" className={ROW_ACTION_CLASS} onPress={onRegister}>
            {S.delivery.registerNewborn}
          </Button>
        ) : null}
      </td>
    </tr>
  )
}
