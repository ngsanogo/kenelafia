import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { Encounter } from '@kenelafia/domain/entities'
import { programIdFromEncounterType } from '@/clinical/catalog'
import { localCodeOf } from '@kenelafia/domain/coding'
import { primaryPerformerId } from '@kenelafia/domain/encounterPerformer'
import { isVisit, listEncounters, type EncounterListAccess } from './clinical'

export interface ClinicalTimelineEntry {
  encounter: Encounter
  programId: ReturnType<typeof programIdFromEncounterType>
  typeCode: string
}

export async function clinicalTimeline(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  /** User-view callers must pass access; omit only for system derivations. */
  access?: EncounterListAccess,
): Promise<ClinicalTimelineEntry[]> {
  const encounters = await listEncounters(db, repos, patientId, undefined, access)
  return encounters.map((encounter) => {
    const typeCode = localCodeOf(encounter.type) ?? encounter.type.text ?? ''
    return {
      encounter,
      programId: programIdFromEncounterType(typeCode),
      typeCode,
    }
  })
}

export async function finishedClinicalTimeline(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  access?: EncounterListAccess,
): Promise<ClinicalTimelineEntry[]> {
  return (await clinicalTimeline(db, repos, patientId, access)).filter(
    (e) => e.encounter.status === 'finished',
  )
}

/**
 * The visit the "Patient en cours" chip resumes: this clinician's most recent in-progress visit with
 * the patient. `undefined` when there is none — the chip then opens the chart.
 */
export async function resumableVisit(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  practitionerId: string,
  access?: EncounterListAccess,
): Promise<ClinicalTimelineEntry | undefined> {
  return (await clinicalTimeline(db, repos, patientId, access)).find(
    (e) =>
      e.encounter.status === 'in-progress' &&
      isVisit(e.encounter) &&
      primaryPerformerId(e.encounter) === practitionerId,
  )
}
