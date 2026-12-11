import type { SyncMeta } from '../syncMeta'

/**
 * How the patient was reached. `sms` is also how a recall the worklist texted through the server is
 * recorded; every other channel is one the staff used themselves.
 */
export type ContactChannel = 'phone' | 'sms' | 'home-visit' | 'community-worker' | 'other'

/** The result of the attempt. */
export type ContactOutcome =
  'reached' | 'no-answer' | 'wrong-number' | 'message-left' | 'refused' | 'other'

/**
 * A recorded ATTEMPT to contact a patient about a recall: a missed appointment, an appointment to
 * confirm, or a recall texted from the worklist through the server. A traceability record: who was
 * contacted, when, by which channel, with what result — so the recall-honoured rate over the 8 WHO
 * ANC contacts becomes measurable, and two synced workstations do not call the same
 * patient twice.
 *
 * APPEND-ONLY history: every attempt is a row of its own and none is ever edited, because the
 * record answers "how many times, by whom and how did we try" — an attempt overwritten by the next
 * one would erase the calls that went unanswered. `dueCode` identifies the recall the attempt is
 * about (for the appointment worklist, the appointment's id — a stable per-line recall key); the
 * pair (patientId, dueCode) is the dedup key the worklist reads to hide a line someone already
 * worked. Whether the appointment was still ahead or already missed is not stored: its own date
 * against `at` says it. It replicates like every other clinical entity, which is exactly what lets
 * a peer station see the attempt and skip the line.
 */
export interface ContactAttempt extends SyncMeta {
  kind: 'ContactAttempt'
  patientId: string
  /** The recall this attempt addresses (for a worklist line, the appointment's id). Cleartext dedup key. */
  dueCode: string
  channel: ContactChannel
  outcome: ContactOutcome
  /** When the attempt was made (ISO). Cleartext — the history / ordering / recency key. */
  at: string
  /** Optional free-text note (SEALED — it may name a person or a reason). */
  note?: string
}
