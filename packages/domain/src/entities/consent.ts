import type { SyncMeta } from '../syncMeta'

/**
 * Consent purpose (CdC §5.5). `care` = treatment; others are secondary use.
 * `secondary-reuse` gates warehouse ELT / bulk reuse (CNIL §9.4/9.7). `sms-reminders` is a
 * contact preference, not secondary use.
 */
export type ConsentPurpose =
  'care' | 'quality' | 'research' | 'data-sharing' | 'secondary-reuse' | 'sms-reminders'
export type ConsentDecision = 'permit' | 'deny'

/**
 * Granular consent by purpose — legal gate for secondary use. Append-only: a revision creates a
 * new row that `supersedes` the previous (see `domain/consent.ts`).
 */
export interface Consent extends SyncMeta {
  kind: 'Consent'
  patientId: string
  purpose: ConsentPurpose
  decision: ConsentDecision
  /** Plain-text purpose/study (optional). */
  scope?: string
  /** Study identifier (per-study consent). */
  studyId?: string
  effectiveDate: string // decision date (ISO)
  note?: string
  supersedes?: string // replaced previous decision (append-only)
}
