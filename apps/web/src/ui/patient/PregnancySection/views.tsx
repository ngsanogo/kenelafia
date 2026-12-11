import { Baby, CircleCheck, CircleDot, CircleX, Printer, Pencil, Stethoscope } from 'lucide-react'
import { TD_CLASS, TH_CLASS, TR_CLASS, Button, Card, Table } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { Encounter, Pregnancy } from '@kenelafia/domain/entities'
import { pregnancySummary } from '@/repo/pregnancy'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { LINK_CLASS, StatusMark } from '../registerParts'

export function OngoingPregnancy({
  pregnancy,
  today,
  onClose,
  onPrint,
  onCorrectLmp,
}: {
  pregnancy: Pregnancy
  today: string
  onClose: () => void
  /** Absent on the résumé strip — carnet print lives on Dossier with the slower lists. */
  onPrint?: () => void
  onCorrectLmp: () => void
}) {
  const summary = pregnancySummary(pregnancy, today)
  const gpaExtra =
    pregnancy.abortions != null || pregnancy.stillbirths != null
      ? ` · A ${pregnancy.abortions ?? '—'}`
      : ''
  return (
    <Card
      title={S.pregnancy.ongoing}
      icon={<Baby size={16} />}
      action={
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onPress={onCorrectLmp}>
            <Pencil size={16} aria-hidden /> {S.pregnancy.correctLmp}
          </Button>
          {onPrint ? (
            <Button variant="secondary" onPress={onPrint}>
              <Printer size={16} aria-hidden /> {S.pregnancy.printCarnet}
            </Button>
          ) : null}
          <Button variant="secondary" onPress={onClose}>
            {S.pregnancy.close}
          </Button>
        </div>
      }
    >
      {/* The four figures a pregnancy is read by, written on the page: no box around a number. */}
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
        <Stat label={S.pregnancy.lmp} value={pregnancy.lmp ? formatRecordedDate(pregnancy.lmp) : '—'} />
        <Stat label={S.pregnancy.ga} value={summary.ga?.label ?? '—'} />
        <Stat label={S.pregnancy.edd} value={pregnancy.edd ? formatRecordedDate(pregnancy.edd) : '—'} />
        <Stat
          label={`${S.pregnancy.gravida} / ${S.pregnancy.para}${gpaExtra}`}
          value={`${pregnancy.gravida ?? '—'} / ${pregnancy.para ?? '—'}`}
        />
      </dl>
    </Card>
  )
}

/**
 * Read-only list of this pregnancy's recorded visits — opening one navigates to it. Starting a new
 * CPN visit is not offered here; that single entry path is {@link ClinicalProgramsSection}.
 */
export function EncounterList({
  encounters,
  onOpen,
}: {
  encounters: Encounter[]
  onOpen: (e: Encounter) => void
}) {
  return (
    <Card title={S.encounter.title} icon={<Stethoscope size={16} />}>
      {encounters.length === 0 ? (
        <p className="text-sm text-muted">{S.encounter.none}</p>
      ) : (
        <Table caption={S.encounter.title} captionHidden>
          <thead>
            <tr>
              <th className={TH_CLASS}>{S.timeline.colVisit}</th>
              <th className={TH_CLASS}>{S.common.columnDate}</th>
              <th className={TH_CLASS}>{S.encounter.ga}</th>
              <th className={TH_CLASS}>{S.common.columnStatus}</th>
            </tr>
          </thead>
          <tbody>
            {encounters.map((e) => {
              const ga = e.gestationalAgeDays != null ? gaLabel(e.gestationalAgeDays) : null
              return (
                <tr key={e.id} className={TR_CLASS}>
                  <td className={TD_CLASS}>
                    <button type="button" onClick={() => onOpen(e)} className={LINK_CLASS}>
                      {e.type.text}
                    </button>
                  </td>
                  <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted`}>
                    {formatRecordedDate(e.periodStart)}
                  </td>
                  <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted`}>{ga ?? ''}</td>
                  <td className={TD_CLASS}>
                    {e.status === 'finished' ? (
                      <StatusMark icon={CircleCheck} tone="muted">
                        {S.encounter.finished}
                      </StatusMark>
                    ) : e.status === 'cancelled' ? (
                      <StatusMark icon={CircleX} tone="muted">
                        {S.encounter.cancelled}
                      </StatusMark>
                    ) : (
                      <StatusMark icon={CircleDot}>{S.encounter.inProgress}</StatusMark>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </Table>
      )}
    </Card>
  )
}

export function PregnancyHistory({ items }: { items: Pregnancy[] }) {
  return (
    <Card title={S.pregnancy.history}>
      <Table caption={S.pregnancy.history} captionHidden>
        <thead>
          <tr>
            <th className={TH_CLASS}>{S.pregnancy.lmp}</th>
            <th className={TH_CLASS}>{S.pregnancy.outcome}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((p) => (
            <tr key={p.id} className={TR_CLASS}>
              <td className={`${TD_CLASS} tabular-nums text-ink`}>
                {p.lmp ? formatRecordedDate(p.lmp) : '—'}
              </td>
              <td className={`${TD_CLASS} text-muted`}>{statusLabel(p.status)}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="text-base font-semibold tabular-nums text-ink">{value}</dd>
    </div>
  )
}

function gaLabel(totalDays: number): string {
  const weeks = Math.floor(totalDays / 7)
  const days = totalDays % 7
  return `${weeks} SA + ${days} j`
}

function statusLabel(status: Pregnancy['status']): string {
  return status === 'completed'
    ? S.pregnancy.statusCompleted
    : status === 'aborted'
      ? S.pregnancy.statusAborted
      : S.pregnancy.statusUnknown
}
