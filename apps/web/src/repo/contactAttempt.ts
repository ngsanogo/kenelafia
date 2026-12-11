import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { ContactAttempt, ContactChannel, ContactOutcome } from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { nowIso } from '@/core/clock'

/**
 * Local traceability that a clinician tried to reach a patient about an overdue recall; it never
 * sends the reminder itself (an SMS/call needs a server, out of scope). Replicates like any
 * clinical entity, so a peer workstation can see it and skip an already-worked line. Append-only:
 * `recordContactAttempt` always creates a new row (the repository refuses an in-place update on an
 * append-only kind).
 */

export interface RecordContactAttemptInput {
  patientId: string
  /** The recall this attempt addresses — for the appointment worklist, the appointment's id. */
  dueCode: string
  channel: ContactChannel
  outcome: ContactOutcome
  /** When the attempt was made; defaults to now. */
  at?: string
  note?: string
}

/**
 * Records a contact attempt. Guarded by `clinical:write` at the repository choke point
 * (`ENTITY_WRITE_PERMISSION.ContactAttempt`), so a role without it is refused here too.
 */
export async function recordContactAttempt(
  _db: KenelafiaDB,
  repos: Repositories,
  input: RecordContactAttemptInput,
  ctx: WriteContext,
): Promise<ContactAttempt> {
  return repos.contactAttempts.create(
    {
      patientId: input.patientId,
      dueCode: input.dueCode,
      channel: input.channel,
      outcome: input.outcome,
      at: input.at ?? nowIso(),
      note: input.note,
    },
    ctx,
  )
}

/**
 * The set of `${patientId}|${dueCode}` recall keys that carry a live contact attempt at or after
 * `sinceIso` — the worklist reads this to hide a line someone already worked (no double call between
 * synced stations). Cleartext only (`patientId`, `dueCode`, `at`, `del` are all clearKeys), so nothing
 * is decrypted and no PHI is touched: the keys are opaque ids.
 */
export async function recentlyContactedKeys(db: KenelafiaDB, sinceIso: string): Promise<Set<string>> {
  const rows = await db.contactAttempts.where('at').aboveOrEqual(sinceIso).toArray()
  const keys = new Set<string>()
  for (const r of rows) {
    if (r.del === 0) keys.add(`${r.patientId}|${r.dueCode}`)
  }
  return keys
}

/** The recall key an appointment-worklist line dedups on (the appointment id is a stable recall key). */
export function recallKey(patientId: string, dueCode: string): string {
  return `${patientId}|${dueCode}`
}

/**
 * Drops the worklist lines already worked: keeps only those whose `(patientId, id)` recall key is
 * not in `contactedKeys` (from {@link recentlyContactedKeys}). Pure, so the dedup is testable
 * without rendering the panel.
 */
export function hideContactedRecalls<A extends { patientId: string; id: string }>(
  items: readonly A[],
  contactedKeys: ReadonlySet<string>,
): A[] {
  return items.filter((a) => !contactedKeys.has(recallKey(a.patientId, a.id)))
}
