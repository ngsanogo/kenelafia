import type { KenelafiaDB } from '@/repo/db/schema'
import { CHANGELOG_ACK_RETENTION_DAYS } from './constants'

/** Purge old acked outbox rows — keeps IndexedDB scans fast over months of use. */
export async function purgeAckedChangeLog(db: KenelafiaDB): Promise<number> {
  const cutoff = Date.now() - CHANGELOG_ACK_RETENTION_DAYS * 24 * 60 * 60 * 1000
  const acked = await db.changeLog.where('syncState').equals('acked').toArray()
  const staleSeqs = acked
    .filter((e) => {
      const ts = Date.parse(e.wallClock)
      return Number.isFinite(ts) && ts < cutoff
    })
    .map((e) => e.seq)
    .filter((s): s is number => s != null)

  if (staleSeqs.length === 0) return 0
  await db.changeLog.bulkDelete(staleSeqs)
  return staleSeqs.length
}
