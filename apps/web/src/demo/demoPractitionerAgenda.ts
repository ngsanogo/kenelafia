import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'

const DEMO_PRACTITIONER_USERNAMES = ['medecin', 'sagefemme', 'infirmier'] as const

/**
 * Spreads demo appointments across several practitioners so the multi-practitioner agenda is visible
 * on first load. Idempotent: only reassigns booked/checked-in future appointments.
 */
export async function seedDemoPractitionerAgenda(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
): Promise<number> {
  const users = await db.users.where('del').equals(0).toArray()
  const practitionerIds = DEMO_PRACTITIONER_USERNAMES.map(
    (username) => users.find((u) => u.username === username)?.id,
  ).filter((id): id is string => Boolean(id))

  if (practitionerIds.length < 2) return 0

  const appts = (await db.appointments.where('del').equals(0).toArray()).filter(
    (a) => a.status === 'booked' || a.status === 'checked-in',
  )
  // The store returns rows in key order, and keys are random: sort by time, then by the patient's
  // readable record number (a sequence, in clear), so every demo spreads the same way.
  const readable = new Map(
    (await db.patients.bulkGet([...new Set(appts.map((a) => a.patientId))])).flatMap((p) =>
      p ? [[p.id, p.readableId] as const] : [],
    ),
  )
  appts.sort(
    (x, y) =>
      x.scheduledStart.localeCompare(y.scheduledStart) ||
      (readable.get(x.patientId) ?? '').localeCompare(readable.get(y.patientId) ?? ''),
  )

  let count = 0
  for (let i = 0; i < appts.length; i++) {
    const target = practitionerIds[i % practitionerIds.length]
    if (appts[i].practitionerId === target) continue
    await repos.appointments.update(appts[i].id, { practitionerId: target }, ctx)
    count++
  }
  return count
}
