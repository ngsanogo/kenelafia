import { useCallback } from 'react'
import { Stethoscope } from 'lucide-react'
import { Alert, Button } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Patient } from '@kenelafia/domain/entities'
import { localCodeOf } from '@kenelafia/domain/coding'
import { encounterListAccessForSession, listOpenEncounters } from '@/repo/clinical'
import type { ClinicalTimelineEntry } from '@/repo/clinicalTimeline'
import { programIdFromEncounterType } from '@/clinical/catalog'
import { encounterPractitionerName } from '@/auth/practitioners'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import { useLoadable } from '@/ui/common/useLoadable'

/**
 * Banner for each open visit (history lists finished only). Silent while loading or on read failure —
 * other chart panels own store errors; do not claim a visit that may not exist.
 */
export function OpenVisitBanner({
  rt,
  session,
  patient,
  onResume,
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
  onResume: (entry: ClinicalTimelineEntry) => void
}) {
  const load = useCallback(async () => {
    const open = await listOpenEncounters(
      rt.db,
      rt.repos,
      patient.id,
      encounterListAccessForSession(session),
    )
    return Promise.all(
      open.map(async (encounter) => {
        const typeCode = localCodeOf(encounter.type) ?? encounter.type.text ?? ''
        return {
          entry: { encounter, typeCode, programId: programIdFromEncounterType(typeCode) },
          clinician: await encounterPractitionerName(rt, encounter, '—'),
        }
      }),
    )
  }, [rt, patient.id, session])
  const { data } = useLoadable(load)
  if (!data || data.length === 0) return null

  return (
    <div className="mt-4 flex flex-col gap-2">
      {data.map(({ entry, clinician }) => (
        <Alert key={entry.encounter.id} tone="warn" role="status">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Stethoscope size={16} className="shrink-0" aria-hidden />
              <p>
                <span className="font-semibold">{S.encounter.openVisitTitle}</span>{' '}
                {fmt(S.encounter.openVisitDetail, {
                  type: entry.encounter.type.text ?? entry.typeCode,
                  date: formatRecordedDay(entry.encounter.periodStart),
                  clinician,
                })}
              </p>
            </div>
            <Button variant="primary" onPress={() => onResume(entry)}>
              {S.encounter.resume}
            </Button>
          </div>
        </Alert>
      ))}
    </div>
  )
}
