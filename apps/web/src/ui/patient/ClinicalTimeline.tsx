import { useCallback, useMemo, useState } from 'react'
import { History } from 'lucide-react'
import { Card, SegmentedControl, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Patient } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { resolveModuleFlags } from '@kenelafia/api-contract'
import {
  buildUnifiedClinicalTimeline,
  UNIFIED_TIMELINE_KINDS,
  type UnifiedTimelineEvent,
  type UnifiedTimelineKind,
  type UnifiedTimelineTarget,
} from '@/repo/unifiedClinicalTimeline'
import { clinicalTimeline, type ClinicalTimelineEntry } from '@/repo/clinicalTimeline'
import { encounterListAccessForSession } from '@/repo/clinical'
import type { Session } from '@/auth/session'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { modalityLabel } from '@/ui/imaging/imagingLabels'
import { useLoadable } from '@/ui/common/useLoadable'
import { LINK_CLASS } from './registerParts'

type FilterId = 'all' | UnifiedTimelineKind

const KIND_LABEL: Record<UnifiedTimelineKind, string> = {
  visit: S.timeline.kindVisit,
  prescription: S.timeline.kindPrescription,
  report: S.timeline.kindReport,
  allergy: S.timeline.kindAllergy,
  imaging: S.timeline.kindImaging,
  immunization: S.timeline.kindImmunization,
  condition: S.timeline.kindCondition,
}

function kindsForSite(site: SiteSingleton | undefined): UnifiedTimelineKind[] {
  const imagingOn = site ? resolveModuleFlags(site).imaging === true : false
  return UNIFIED_TIMELINE_KINDS.filter((k) => k !== 'imaging' || imagingOn)
}

/** An event in words: an imaging request says what was asked for, then where. */
function EventText({ event }: { event: UnifiedTimelineEvent }) {
  const [main, detail] = event.modality
    ? [modalityLabel(event.modality), event.title]
    : [event.title, event.subtitle]
  // One element: the link around it is a flex box, which drops the space before the dash.
  return (
    <span>
      {main}
      {detail ? <span className="text-muted"> — {detail}</span> : null}
    </span>
  )
}

/**
 * Unified clinical chronology for one patient: visits, prescriptions, reports, allergies,
 * imaging (when entitled), immunisations and curated problems — filterable, newest first.
 */
export function ClinicalTimeline({
  rt,
  session,
  patient,
  site,
  onOpenEncounter,
  onNavigateTarget,
  compact = false,
  limit,
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
  /** When set, imaging events follow the site's module entitlements. */
  site?: SiteSingleton
  onOpenEncounter: (entry: ClinicalTimelineEntry) => void
  /** Opens the chart section for a non-visit event (prescriptions, documents, …). */
  onNavigateTarget?: (target: UnifiedTimelineTarget) => void
  /** Résumé strip: fewer rows, no filter chips, different title. */
  compact?: boolean
  limit?: number
}) {
  const availableKinds = useMemo(() => kindsForSite(site), [site])
  const [filter, setFilter] = useState<FilterId>('all')
  const effectiveFilter: FilterId =
    filter === 'imaging' && !availableKinds.includes('imaging') ? 'all' : filter

  const includeKinds = useMemo((): readonly UnifiedTimelineKind[] => {
    if (effectiveFilter === 'all') return availableKinds
    return [effectiveFilter]
  }, [availableKinds, effectiveFilter])

  const rowLimit = limit ?? (compact ? 5 : 40)

  const loadTimeline = useCallback(
    () =>
      buildUnifiedClinicalTimeline(rt.db, rt.repos, patient.id, {
        access: encounterListAccessForSession(session),
        includeKinds,
        limit: rowLimit,
      }),
    [rt, patient.id, session, includeKinds, rowLimit],
  )
  const { data: entries, loadError, reload } = useLoadable(loadTimeline)

  const filterOptions = useMemo(
    () => [
      { id: 'all' as const, label: S.timeline.filterAll },
      ...availableKinds.map((id) => ({ id, label: KIND_LABEL[id] })),
    ],
    [availableKinds],
  )

  async function openEvent(event: UnifiedTimelineEvent) {
    if (event.kind === 'visit' && event.target.type === 'encounter') {
      const list = await clinicalTimeline(
        rt.db,
        rt.repos,
        patient.id,
        encounterListAccessForSession(session),
      )
      const entry = list.find((e) => e.encounter.id === event.target.id)
      if (entry) onOpenEncounter(entry)
      return
    }
    onNavigateTarget?.(event.target)
  }

  if (loadError) return <LoadErrorCard message={loadError} onRetry={() => void reload()} />
  if (entries == null) return <ListSkeleton rows={compact ? 2 : 3} />
  if (entries.length === 0 && compact) return null

  return (
    <Card title={compact ? S.timeline.recentTitle : S.timeline.title} icon={<History size={16} />}>
      {!compact ? (
        <div className="mb-3">
          <SegmentedControl
            aria-label={S.timeline.filterLabel}
            options={filterOptions}
            selected={effectiveFilter}
            onSelect={setFilter}
          />
        </div>
      ) : null}
      {entries.length === 0 ? (
        <p className="text-sm text-muted">{S.timeline.empty}</p>
      ) : (
        <Table caption={compact ? S.timeline.recentTitle : S.timeline.title} captionHidden>
          <thead>
            <tr>
              <th className={TH_CLASS}>{S.timeline.colDate}</th>
              {!compact ? <th className={TH_CLASS}>{S.timeline.colKind}</th> : null}
              <th className={TH_CLASS}>{S.timeline.colEvent}</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((event) => (
              <tr key={`${event.kind}:${event.sortId}`} className={TR_CLASS}>
                <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted`}>
                  {formatRecordedDate(event.at)}
                </td>
                {!compact ? (
                  <td className={`${TD_CLASS} text-muted`}>{KIND_LABEL[event.kind]}</td>
                ) : null}
                <td className={TD_CLASS}>
                  {event.kind === 'visit' || onNavigateTarget ? (
                    <button type="button" onClick={() => void openEvent(event)} className={LINK_CLASS}>
                      <EventText event={event} />
                    </button>
                  ) : (
                    <EventText event={event} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  )
}
