import type { User } from './user'

/**
 * Report integrity seal: who + when + `contentHash` (SHA-256 of signed content). Not a PKI /
 * qualified signature — attribution + tamper evidence in the audited journal.
 */
export interface ReportSignature {
  /** Signatory UUID. */
  signatoryId: string
  /** Display name frozen at signature time (snapshot, never live-linked). */
  signatoryName: string
  /** Signatory role at signature time. */
  signatoryRole: User['role']
  signedAt: string // ISO
  /** SHA-256 (hex) of signed canonical content — detects any later alteration. */
  contentHash: string
}

/**
 * A signed result read by a clinician: who read it, when, and WHICH signed version. Tied to the
 * signature's `contentHash`, so a result signed again over new content is unread again.
 */
export interface ResultAcknowledgement {
  userId: string
  /** Display name frozen when read, like {@link ReportSignature.signatoryName}. */
  userName: string
  at: string // ISO
  /** The `contentHash` of the signature that was read. */
  contentHash: string
}
