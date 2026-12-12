import type { AppRuntime } from '@/app/runtime'
import { formatPatientName } from '../patient/patientLabels'

export interface RecordMatch {
  patientId: string
  recordNumber: string
  /** Empty when the record is inactive (merged or deleted). */
  name: string
}

/**
 * Resolve a "N° de dossier" like other screens: patient index first (journaled search + confirm
 * name), then clear `readableId` without decrypting (merged/deleted still have an id the server
 * can resolve). Case-insensitive whole match, never a prefix.
 */
export async function findRecordByNumber(
  rt: Pick<AppRuntime, 'db' | 'patientIndex'>,
  typed: string,
): Promise<RecordMatch | null> {
  const wanted = typed.trim().toUpperCase()
  if (!wanted) return null
  const active = rt.patientIndex
    .search(wanted)
    .patients.find((p) => p.readableId.toUpperCase() === wanted)
  if (active) {
    return { patientId: active.id, recordNumber: active.readableId, name: formatPatientName(active) }
  }
  const rows = await rt.db.patients.where('readableId').equalsIgnoreCase(wanted).toArray()
  const row = rows.find((r) => r.del !== 1) ?? rows[0]
  if (!row) return null
  return { patientId: row.id, recordNumber: row.readableId, name: '' }
}
