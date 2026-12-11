import { useCallback } from 'react'
import type { OfferedSlot } from '@kenelafia/api-contract'
import type { VisitMotive } from '@kenelafia/domain/entities'
import type { AppRuntime } from '@/app/runtime'
import { nowLocalDateTimeIso } from '@/core/clock'
import { listMotives } from '@/repo/visitMotives'
import { listAgendas, nextFreeSlot } from '@/repo/practitionerAgendas'
import { useLoadable } from '@/ui/common/useLoadable'

/**
 * What a booking form needs from the facility's agenda: the active motives to book, and
 * the next free time for a motive with a clinician, read from this workstation. Before any motive
 * exists the list is empty and the form keeps the fixed visit types.
 */
export function useBookingMotives(rt: AppRuntime): {
  motives: readonly VisitMotive[]
  /** The motives have been read: an empty list then means the facility has none. */
  ready: boolean
  findNextFree: (motive: VisitMotive, practitionerId: string) => Promise<OfferedSlot | null>
} {
  const load = useCallback(() => listMotives(rt.repos), [rt])
  const { data } = useLoadable(load)
  const findNextFree = useCallback(
    async (motive: VisitMotive, practitionerId: string) => {
      const agenda = (await listAgendas(rt.repos)).get(practitionerId)
      if (!agenda) return null
      return nextFreeSlot(rt.db, rt.repos, { agenda, motive, now: nowLocalDateTimeIso() })
    },
    [rt],
  )
  return { motives: data ?? [], ready: data !== null, findNextFree }
}
