import type { Patient } from '@kenelafia/domain/entities'
import { formatPatientName } from '@kenelafia/domain/patientDisplay'
import type { KenelafiaDB } from '@/repo/db/schema'
import type { PatientIndex } from '@/repo/patientIndex'
import type { Repositories } from '@/repo/repositories'

/**
 * Names the patient a journal entry points at. The journal holds ids only, so that reading it does
 * not reveal who is followed here: names are found when it is read, for someone with
 * `patient:read`. A merged record answers with the one it was merged into, since what was read
 * before the merge stays under its own id.
 */
export async function journalPatientNames(
  db: KenelafiaDB,
  repos: Repositories,
  index: PatientIndex,
): Promise<(targetId: string) => string | undefined> {
  const patients: readonly Patient[] = index.isOpen ? index.all() : await repos.patients.listActive()
  const names = new Map(patients.map((p) => [p.id, `${formatPatientName(p)} (${p.readableId})`]))
  const mergedInto = new Map<string, string>()
  await db.patients
    .where('mergedInto')
    .above('')
    .each((row) => {
      if (row.mergedInto) mergedInto.set(row.id, row.mergedInto)
    })
  return (targetId) => {
    const seen = new Set<string>()
    let id: string | undefined = targetId
    while (id !== undefined && !names.has(id) && !seen.has(id)) {
      seen.add(id)
      id = mergedInto.get(id)
    }
    return id === undefined ? undefined : names.get(id)
  }
}
