import { resolveMerged } from '@/repo/patients'
import type { Repositories } from '@/repo/repositories'
import type { Patient } from '@kenelafia/domain/entities'

/**
 * The patients the rows of a list name, keyed by the id each row carries: the record it was written
 * under, or the one that absorbed it since.
 *
 * In parallel: a sequential `await` on each row was a main-thread stall on low-end tablets once a
 * worklist held more than a handful of distinct patients.
 */
export async function hydratePatientsById(
  repos: Repositories,
  ids: Iterable<string>,
): Promise<Map<string, Patient>> {
  const unique = [...new Set(ids)]
  const rows = await Promise.all(unique.map((id) => resolveMerged(repos, id)))
  const map = new Map<string, Patient>()
  for (let i = 0; i < unique.length; i++) {
    const patient = rows[i]
    if (patient) map.set(unique[i], patient)
  }
  return map
}
