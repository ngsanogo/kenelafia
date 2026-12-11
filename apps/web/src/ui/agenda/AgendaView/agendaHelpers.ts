import { useEffect, useState } from 'react'
import { addDays } from '@/clinical/obstetric'
import { nowLocalDateTimeIso } from '@/core/clock'

/** The seven days of the week that starts on `monday`. */
export function weekDays(monday: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i))
}

/** The workstation's local "YYYY-MM-DDTHH:mm:ss", refreshed every minute (the "now" rule, waits). */
export function useNowStamp(): string {
  const [stamp, setStamp] = useState(nowLocalDateTimeIso)
  useEffect(() => {
    const id = setInterval(() => setStamp(nowLocalDateTimeIso()), 60_000)
    return () => clearInterval(id)
  }, [])
  return stamp
}
