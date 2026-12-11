import { useCallback } from 'react'
import { BookOpen } from 'lucide-react'
import { Card, SectionHeading, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import { listPatientHistory, type PatientHistoryItem } from '@/repo/patientHistory'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { LINK_CLASS } from './registerParts'

const HEADING = { title: S.history.title, icon: <BookOpen size={16} />, description: S.history.hint }

const FAMILY_LABEL: Record<PatientHistoryItem['family'], string> = {
  medical: S.history.familyMedical,
  surgical: S.history.familySurgical,
  family: S.history.familyFamily,
  obstetric: S.history.familyObstetric,
  habitus: S.history.familyHabitus,
}

/**
 * Read-only structured history (`clinical:read` at the call site). Empty → nothing; load failure
 * must not look like "no history"; loading uses a skeleton.
 */
export function PatientHistoryPanel({
  rt,
  patientId,
  onOpenEncounter,
}: {
  rt: AppRuntime
  patientId: string
  onOpenEncounter?: (encounterId: string) => void
}) {
  const loadHistory = useCallback(() => listPatientHistory(rt.db, rt.repos, patientId), [rt, patientId])
  const {
    data: rows,
    loadError,
    reload,
  } = useLoadable(loadHistory, { fallbackMessage: S.history.loadError })

  if (loadError) {
    return (
      <LoadErrorCard
        title={<SectionHeading {...HEADING} className="mb-4" />}
        message={loadError}
        onRetry={() => void reload()}
      />
    )
  }

  if (rows == null) {
    return (
      <Card {...HEADING}>
        <ListSkeleton rows={2} />
      </Card>
    )
  }

  if (rows.length === 0) return null

  return (
    <Card {...HEADING}>
      <Table caption={S.history.title} captionHidden>
        <thead>
          <tr>
            <th className={TH_CLASS}>{S.history.colItem}</th>
            <th className={TH_CLASS}>{S.common.columnDate}</th>
          </tr>
        </thead>
        {groupByFamily(rows).map(([family, items]) => (
          <tbody key={family}>
            <tr>
              <th
                scope="rowgroup"
                colSpan={2}
                className="px-3 pt-4 pb-1 text-left text-sm font-semibold text-ink"
              >
                {FAMILY_LABEL[family]}
              </th>
            </tr>
            {items.map((item) => (
              <tr key={`${item.conceptCode}:${item.code}`} className={TR_CLASS}>
                <td className={TD_CLASS}>
                  {onOpenEncounter && item.lastEncounterId ? (
                    <button
                      type="button"
                      className={LINK_CLASS}
                      onClick={() => onOpenEncounter(item.lastEncounterId!)}
                    >
                      {item.label}
                    </button>
                  ) : (
                    item.label
                  )}
                </td>
                <td className={`${TD_CLASS} tabular-nums text-muted`}>
                  {item.count > 1
                    ? fmt(S.history.seenMany, {
                        n: item.count,
                        date: formatRecordedDate(item.lastSeen),
                      })
                    : fmt(S.history.seenOnce, { date: formatRecordedDate(item.lastSeen) })}
                </td>
              </tr>
            ))}
          </tbody>
        ))}
      </Table>
    </Card>
  )
}

function groupByFamily(
  rows: PatientHistoryItem[],
): [PatientHistoryItem['family'], PatientHistoryItem[]][] {
  const map = new Map<PatientHistoryItem['family'], PatientHistoryItem[]>()
  for (const row of rows) {
    const arr = map.get(row.family) ?? []
    arr.push(row)
    map.set(row.family, arr)
  }
  return [...map.entries()]
}
