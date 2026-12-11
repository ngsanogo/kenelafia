import type { CareMilestone } from '@/clinical/careCalendar'
import { AlertTriangle, CalendarDays, Circle, CircleCheck } from 'lucide-react'
import { Card, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { todayLocalIso } from '@/core/clock'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import { StatusMark } from './registerParts'

/** Obstetric follow-up from LMP; the next upcoming step is bold. */
export function CareCalendar({
  milestones,
  today = todayLocalIso(),
}: {
  milestones: CareMilestone[]
  /** Local calendar day `YYYY-MM-DD`. Tests pass it; the screen uses the workstation day. */
  today?: string
}) {
  const next = milestones.find((m) => !m.done && m.date >= today)
  return (
    <Card title={S.pregnancy.carePlanTitle} icon={<CalendarDays size={16} />}>
      <Table caption={S.pregnancy.carePlanTitle} captionHidden>
        <thead>
          <tr>
            <th className={TH_CLASS}>{S.pregnancy.careColStep}</th>
            <th className={TH_CLASS}>{S.common.columnDate}</th>
            <th className={TH_CLASS}>{S.pregnancy.careColTerm}</th>
            <th className={TH_CLASS}>{S.pregnancy.careColKind}</th>
            <th className={TH_CLASS}>{S.common.columnStatus}</th>
          </tr>
        </thead>
        <tbody>
          {milestones.map((m) => {
            const overdue = !m.done && m.date < today
            return (
              <tr key={m.code} className={TR_CLASS}>
                <td className={`${TD_CLASS} ${m === next ? 'font-semibold' : ''} text-ink`}>
                  {m.frLabel}
                </td>
                <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted`}>
                  {formatRecordedDay(m.date)}
                </td>
                <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted`}>
                  {fmt(S.pregnancy.gestationalWeeksShort, { weeks: m.saTarget })}
                </td>
                <td className={`${TD_CLASS} text-muted`}>
                  {m.kind === 'cpn'
                    ? S.pregnancy.careKindCpn
                    : m.kind === 'echo'
                      ? S.pregnancy.careKindEcho
                      : S.pregnancy.careKindAdmin}
                </td>
                <td className={TD_CLASS}>
                  {m.done ? (
                    <StatusMark icon={CircleCheck} tone="muted">
                      {S.pregnancy.careStatusDone}
                    </StatusMark>
                  ) : overdue ? (
                    <StatusMark icon={AlertTriangle} tone="warn">
                      {S.pregnancy.careStatusOverdue}
                    </StatusMark>
                  ) : (
                    <StatusMark icon={Circle}>{S.pregnancy.careStatusUpcoming}</StatusMark>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </Table>
    </Card>
  )
}
