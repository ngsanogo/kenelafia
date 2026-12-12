import type { SyncMeta } from '../syncMeta'
import type { PasswordHash, Role } from '@kenelafia/api-contract'

export interface User extends SyncMeta {
  kind: 'User'
  name: string
  /** Login identifier — unique per site, synchronizable. */
  username: string
  /** Application role (RBAC, `ROLE_PERMISSIONS` in `@kenelafia/api-contract`). */
  role: Role
  /** Absent if profile comes from server — password never leaves the workstation. */
  passwordHash?: PasswordHash
  /**
   * Last day the person may sign in (`YYYY-MM-DD`, the facility's wall clock, inclusive): a
   * temporary account — an intern, a locum, a mission. Absent or null: no end. Set by `user:manage`
   * only; the server refuses the person from the next day (`accessEndState`, api-contract).
   */
  accessEndsOn?: string | null
  /**
   * The number the profession gave this person (registration with the order, national number), as
   * written on their own papers: printed under their name on what they prescribe and sign. Absent or
   * null: none. Set by `user:manage` only: it vouches for a right to practise.
   */
  professionalNumber?: string | null
  /**
   * This workstation's last sign-in or unlock by this person (ISO). Local-only: stripped before
   * sync and kept across pulls. Offline, the idle delay runs from it (ADR 0004).
   */
  lastSuccessfulLoginAt?: string | null
}

/**
 * Per-user rights policy (RBAC overrides). Syncable across workstations.
 * Convention: 1 policy per user, id = userId.
 */
export interface UserPolicy extends SyncMeta {
  kind: 'UserPolicy'
  /** Policy target user (redundant with id, for clarity). */
  userId: string
  /** Permissions explicitly added. Only a closed list has an effect (`GRANTABLE_PERMISSIONS`, ADR 0015). */
  grant: string[]
  /** Permissions explicitly removed (revoke). */
  revoke: string[]
  /** Business justification (audit): "leave replacement", "temporary cashier"… */
  reason?: string
  /** Actor who applied the policy (business copy; full audit in SyncMeta). */
  managedBy?: string
}
