import { useEffect, useState } from 'react'

/** An existing appointment overlapping the target slot, ready to display. */
export interface SlotConflictView {
  /** Wall-clock time "HH:mm" of the conflicting appointment. */
  time: string
  /** Who/what occupies the slot (patient name, program…). */
  label: string
}

/** Finds practitioner AND resource appointments overlapping a slot. */
export type FindSlotConflicts = (
  date: string,
  time: string,
  practitionerId: string,
  durationMinutes: number,
  resourceId: string | undefined,
) => Promise<SlotConflictView[]>

export interface SlotConflictCheck {
  conflicts: SlotConflictView[]
  /**
   * The lookup failed. Booking stays allowed (warn-never-block), but silently clearing the conflicts
   * would look like a free slot — fail-open on the one check that exists to prevent double-booking.
   */
  failed: boolean
}

const NOTHING_FOUND: SlotConflictCheck = { conflicts: [], failed: false }

/** Looks the slot up each time it changes. No `find`, no warning. */
export function useSlotConflicts(
  find: FindSlotConflicts | undefined,
  date: string,
  time: string,
  practitionerId: string,
  durationMinutes: number,
  resourceId: string,
): SlotConflictCheck {
  const [check, setCheck] = useState(NOTHING_FOUND)
  const room = resourceId.trim() || undefined
  useEffect(() => {
    if (!find || !date || !time) {
      setCheck(NOTHING_FOUND)
      return
    }
    // A slow answer about a slot left since must not overwrite the one about the slot on screen.
    let stale = false
    setCheck((previous) => ({ ...previous, failed: false }))
    find(date, time, practitionerId, durationMinutes, room).then(
      (conflicts) => {
        if (!stale) setCheck({ conflicts, failed: false })
      },
      () => {
        if (!stale) setCheck({ conflicts: [], failed: true })
      },
    )
    return () => {
      stale = true
    }
  }, [find, date, time, practitionerId, durationMinutes, room])
  return check
}
