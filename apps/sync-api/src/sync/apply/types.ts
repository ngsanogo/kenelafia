import type {
  ApplyReason,
  EntityKind,
  PushOutcome,
  ServerIdentity,
  WriteOp,
} from '@kenelafia/api-contract'

/**
 * Entity kinds whose durable create/update/delete is journalled into `access_audit` in the same
 * transaction as `saveEntity` (eCRF-style dossier / questionnaire / response trail).
 * Field NAMES only; values stay in the sealed entity payload.
 */
export const MUTATION_AUDIT_KINDS = new Set<EntityKind>(['Patient', 'FormDefinition', 'FormResponse'])

export function mutationAuditAction(op: WriteOp): string {
  if (op === 'create') return 'entity.create'
  if (op === 'delete') return 'entity.delete'
  return 'entity.update'
}

/** Optional person-session context so mutation rows carry session correlation. */
export interface ApplyPushAuditContext {
  sessionId: string | null
  authoritativeUserId: string | null
}

export interface ApplyBatchResult {
  results: { changeId: string; outcome: PushOutcome; reason?: ApplyReason }[]
  acked: string[]
  /** The facility's and the pushing workstation's counts once this batch is in (ADR 0020). */
  identity: ServerIdentity
  /**
   * Attachment ids whose DELETE tombstone landed in this batch. The caller erases their object from
   * the store AFTER the transaction commits — an external S3 call must not run inside the DB
   * transaction (a rollback would leave the bytes gone but the tombstone unrecorded).
   */
  purgedAttachmentIds: string[]
}

/**
 * A push whose body contradicts the authenticated token — the body claims a `siteId`/`deviceId`
 * other than the one the bearer proves. It is thrown, not returned, because it aborts the whole
 * batch before any change is examined; the route maps `code` to a problem. Carrying the reason as
 * a TYPED discriminant (not `new Error('site_mismatch')` recovered by string-comparing
 * `err.message`) means a typo cannot silently turn a rejection into a 500, and adding a code is a
 * compile error at every exhaustive switch until it is handled.
 */
export type PushPreconditionCode = 'site_mismatch' | 'device_mismatch'
export class PushPreconditionError extends Error {
  constructor(readonly code: PushPreconditionCode) {
    super(code)
    this.name = 'PushPreconditionError'
  }
}
