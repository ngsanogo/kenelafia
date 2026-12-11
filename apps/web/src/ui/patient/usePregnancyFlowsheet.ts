import { useCallback } from 'react'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Pregnancy } from '@kenelafia/domain/entities'
import { encounterListAccessForSession, listEncounters, pregnancyObservations } from '@/repo/clinical'
import { buildFlowsheet, type Flowsheet } from '@/clinical/flowsheet'
import { useLoadable, type Loadable } from '@/ui/common/useLoadable'

/**
 * Loads the flowsheet for one pregnancy: its visits and its active observations.
 *
 * Shared by `LongitudinalView` and the visit form's longitudinal group, so both mount the same
 * query. The pregnancy scoping is not incidental — a flowsheet that mixed two pregnancies would put
 * last year's fundal height beside this one's.
 *
 * Returns the `useLoadable` triad: `data` is `null` until loaded, so a caller can distinguish "not
 * yet" from "nothing to show" (`rows.length === 0`), and `loadError` so a failed read is said rather
 * than rendered as a pregnancy with no recorded visit.
 */
export function usePregnancyFlowsheet(
  rt: AppRuntime,
  session: Session,
  pregnancy: Pregnancy,
): Loadable<Flowsheet> {
  const loadFlowsheet = useCallback(async () => {
    const [encs, obs] = await Promise.all([
      listEncounters(
        rt.db,
        rt.repos,
        pregnancy.patientId,
        pregnancy.id,
        encounterListAccessForSession(session),
      ),
      pregnancyObservations(rt.db, rt.repos, pregnancy.id),
    ])
    return buildFlowsheet(encs, obs)
  }, [rt, session, pregnancy.id, pregnancy.patientId])
  return useLoadable(loadFlowsheet)
}
