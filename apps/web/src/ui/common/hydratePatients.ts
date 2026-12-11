import type { Patient } from '@kenelafia/domain/entities'

/**
 * Parallel patient hydrate for queue screens.
 * Sequential `await get(id)` on each row was a main-thread stall on low-end tablets
 * once a worklist held more than a handful of distinct patients.
 */
export async function hydratePatientsById(
  get: (id: string) => Promise<Patient | undefined>,
  ids: Iterable<string>,
): Promise<Map<string, Patient>> {
  const unique = [...new Set(ids)]
  const rows = await Promise.all(unique.map((id) => get(id)))
  const map = new Map<string, Patient>()
  for (let i = 0; i < unique.length; i++) {
    const patient = rows[i]
    if (patient) map.set(unique[i], patient)
  }
  return map
}
