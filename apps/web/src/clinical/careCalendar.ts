import { addDays, gestationalAge } from './obstetric'
import type { VisitScheduleEntry } from './types'

/**
 * Obstetric follow-up from LMP; target echos at 12, 22, 32 SA. ⚠️ TO BE VALIDATED BY A CLINICIAN.
 */

export interface CareMilestone {
  code: string
  frLabel: string
  date: string
  saTarget: number
  kind: 'cpn' | 'echo' | 'admin'
  done?: boolean
}

/** Fixed milestone (not on the chosen CPN schedule); date from LMP. */
export interface FixedMilestone {
  code: string
  frLabel: string
  saTarget: number
  kind: 'echo' | 'admin'
}

/**
 * Versioned obstetric milestones in the signed pack fingerprint; target weeks drive follow-up.
 * ⚠️ TO BE VALIDATED BY A CLINICIAN.
 */
export const FIXED_CARE_MILESTONES: FixedMilestone[] = [
  { code: 'ECHO12', frLabel: 'Échographie datation (~12 SA)', saTarget: 12, kind: 'echo' },
  { code: 'ECHO22', frLabel: 'Échographie morphologique (~22 SA)', saTarget: 22, kind: 'echo' },
  { code: 'ECHO32', frLabel: 'Échographie croissance (~32 SA)', saTarget: 32, kind: 'echo' },
  { code: 'DECL15', frLabel: 'Déclaration grossesse (~15 SA)', saTarget: 15, kind: 'admin' },
]

export function buildCareCalendar(
  lmp: string,
  schedule: VisitScheduleEntry[],
  completedTypeCodes: string[] = [],
  atIso: string,
): CareMilestone[] {
  const done = new Set(completedTypeCodes)
  const ga = gestationalAge(lmp, atIso)
  const saNow = ga?.weeks ?? 0

  const cpn: CareMilestone[] = schedule.map((v) => ({
    code: v.code,
    frLabel: v.frLabel,
    date: addDays(lmp, v.saCible * 7),
    saTarget: v.saCible,
    kind: 'cpn',
    done: done.has(v.code),
  }))

  const fixed: CareMilestone[] = FIXED_CARE_MILESTONES.map((m) => ({
    code: m.code,
    frLabel: m.frLabel,
    date: addDays(lmp, m.saTarget * 7),
    saTarget: m.saTarget,
    kind: m.kind,
  }))

  const all = [...cpn, ...fixed].sort((a, b) => a.date.localeCompare(b.date))
  for (const m of all) {
    if (m.kind !== 'cpn' && saNow >= m.saTarget) m.done = true
  }
  return all
}
