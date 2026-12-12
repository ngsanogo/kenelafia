import type pg from 'pg'
import {
  canWriteEntity,
  forbiddenFieldTransition,
  isUuidV4,
  type Permission,
  type PermissionOverrides,
  type ReviewReason,
  type StoredEntity,
  type WireChange,
} from '@kenelafia/api-contract'
import {
  patientAccessForRole,
  patientAccessIsFull,
  projectPatientPatchForAccess,
} from '../../crypto/identityVault.js'
import type { PayloadKeyring } from '../../crypto/payloadCrypto.js'
import { loadEntitiesBatch } from './load.js'

export async function preloadKnownAuthors(
  client: pg.PoolClient,
  siteId: string,
  authorIds: string[],
): Promise<Set<string>> {
  const known = new Set<string>()
  const valid = authorIds.filter((id) => isUuidV4(id))
  if (valid.length === 0) return known
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM entities
     WHERE site_id = $1 AND entity_type = 'User' AND id = ANY($2::uuid[])`,
    [siteId, valid],
  )
  for (const row of rows) known.add(row.id)
  return known
}

/**
 * The author's role *right now*, from `facility_users` — the table `authMiddleware` joins, so it is
 * exactly the role a live request from that person would carry. Null when the person has no account
 * row on this site.
 *
 * The replicated `User` entity is NOT consulted: it is client-written, and a role read from it is a
 * role the author could have chosen. A person without an account row cannot sign in to this server
 * at all; a replay must not grant them more than a live request would. {@link replayRoleReason}
 * parks such a change as `unknown_author` (retryable) rather than `forbidden_role` (terminal): once
 * the account row lands, the requeue succeeds.
 */
export async function authorCurrentRole(
  client: pg.PoolClient,
  siteId: string,
  authorId: string,
): Promise<string | null> {
  if (!isUuidV4(authorId)) return null
  const accounts = await loadAccounts(client, siteId, [authorId])
  return accounts.get(authorId)?.role ?? null
}

/** What the server holds of an account: its job, whether it is closed, its last day, its names. */
export interface HeldAccount {
  role: string
  deactivatedAt: Date | null
  accessEndsOn: string | null
  name: string
  username: string
}

/**
 * The account of each of `userIds` on this site, from `facility_users`. `role` is TEXT NOT NULL: a
 * row either exists with a role or does not exist at all — the dbSchema nullability comparison
 * holds this declaration to the catalog.
 */
export async function loadAccounts(
  client: pg.PoolClient,
  siteId: string,
  userIds: readonly string[],
): Promise<Map<string, HeldAccount>> {
  const accounts = new Map<string, HeldAccount>()
  const valid = userIds.filter((id) => isUuidV4(id))
  if (valid.length === 0) return accounts
  // `::text`: a DATE read as a JavaScript Date lands on the server's own midnight, a day off west of
  // UTC; the calendar day itself is what the rule compares.
  const { rows } = await client.query<{
    user_id: string
    role: string
    deactivated_at: Date | null
    access_ends_on: string | null
    name: string
    username: string
  }>(
    `SELECT user_id, role, deactivated_at, access_ends_on::text AS access_ends_on, name, username
       FROM facility_users WHERE site_id = $1 AND user_id = ANY($2::uuid[])`,
    [siteId, valid],
  )
  for (const row of rows) {
    accounts.set(row.user_id, {
      role: row.role,
      deactivatedAt: row.deactivated_at,
      accessEndsOn: row.access_ends_on,
      name: row.name,
      username: row.username,
    })
  }
  return accounts
}

const ACCOUNT_POLICED_FIELDS = [
  'role',
  'deletedAt',
  'del',
  'accessEndsOn',
  'professionalNumber',
  'name',
  'username',
] as const

/**
 * Does this change touch a `User` field that is compared, not just seen — its role, its activation,
 * its last day, its professional number, its name or its login (`User.role`, `.deletedAt`, `.del`,
 * `.accessEndsOn`, `.professionalNumber`, `.name`, `.username` in PRIVILEGED_FIELD_RULES)?
 */
export function touchesUserAccount(change: WireChange): boolean {
  return (
    change.entityType === 'User' &&
    ACCOUNT_POLICED_FIELDS.some((field) => Object.hasOwn(change.patch, field))
  )
}

/**
 * The values the server already holds for a change's `whenChanged` policed fields, for
 * {@link forbiddenFieldTransition}: the mark of a visit, or an account's role, activation, last day
 * and names. For an account its row is the authority; the stored `User` entity stands in only when no
 * account row exists yet (a user an administrator created offline, whose mirror has not landed). Null
 * when nothing is held — the rules then fire on presence. A visit not stored yet carries no mark.
 */
export function heldPolicedValues(
  change: WireChange,
  accounts: ReadonlyMap<string, HeldAccount>,
  stored: StoredEntity | null,
): Record<string, unknown> | null {
  if (change.entityType === 'Encounter') return { sensitive: stored?.payload.sensitive }
  if (!touchesUserAccount(change)) return null
  const account = accounts.get(change.entityId)
  // The names are the record's, which a person's own rename and a twin rename move, and the
  // account row's only until the record lands (an account the server created first).
  const recorded = (field: 'name' | 'username'): Record<string, string> => {
    const value = stored?.payload[field]
    const held = typeof value === 'string' ? value : account?.[field]
    return held === undefined ? {} : { [field]: held }
  }
  const named = {
    ...recorded('name'),
    ...recorded('username'),
    // Held by the record alone: the account row has no use for it.
    professionalNumber: stored?.payload.professionalNumber ?? null,
  }
  if (account !== undefined) {
    return {
      role: account.role,
      deletedAt: account.deactivatedAt,
      del: account.deactivatedAt === null ? 0 : 1,
      accessEndsOn: account.accessEndsOn,
      ...named,
    }
  }
  if (!stored) return null
  const { role, deletedAt, del, accessEndsOn } = stored.payload
  return {
    ...(typeof role === 'string' ? { role } : {}),
    deletedAt: deletedAt ?? null,
    del: del === 1 ? 1 : 0,
    accessEndsOn: typeof accessEndsOn === 'string' ? accessEndsOn : null,
    ...named,
  }
}

/** Strings off a stored record: one that names no right matches none. */
function permissionList(value: unknown): Permission[] {
  return Array.isArray(value) ? value.filter((p): p is Permission => typeof p === 'string') : []
}

/**
 * The exceptions of `userId`, from their stored `UserPolicy` (convention: one policy per user,
 * entity id === userId — see the UserPolicy entity). Read the same way `authorCurrentRole` reads the
 * author's `User` entity: decrypt the stored payload under the site keyring.
 *
 * Only a holder of `user:manage` can have written it: `ENTITY_WRITE_PERMISSION.UserPolicy`, on the
 * push and on the replay, and no exception grants that right. What a grant may add is the closed
 * list of `GRANTABLE_PERMISSIONS`, applied where the rights are computed, not here.
 *
 * Empty when there is no policy — and CRUCIALLY when the policy has been CLEARED. `clearUserPolicy`
 * soft-deletes the entity, `loadEntitiesBatch` does not filter tombstones, and a soft-deleted policy
 * keeps its old lists in the payload; reading them back verbatim would enforce an exception an
 * admin has already lifted, forever. So a `deletedAt`/`del` tombstone yields none.
 */
export async function loadUserOverrides(
  client: pg.PoolClient,
  siteId: string,
  userId: string | null,
  keyring: PayloadKeyring,
): Promise<PermissionOverrides> {
  const none: PermissionOverrides = { grant: [], revoke: [] }
  if (!userId || !isUuidV4(userId)) return none
  const stored = await loadEntitiesBatch(
    client,
    siteId,
    [{ entityType: 'UserPolicy', entityId: userId }],
    keyring,
  )
  const policy = stored.get(`UserPolicy:${userId}`)?.payload
  if (!policy || policy.deletedAt != null || policy.del === 1) return none
  return { grant: permissionList(policy.grant), revoke: permissionList(policy.revoke) }
}

/**
 * The role gate for a replay, re-derived from the author's *current* role.
 *
 * ORDER IS LOAD-BEARING: this must run AFTER the author gate, never before, and an author without
 * an account row is `unknown_author`, never `forbidden_role`. An author the server has not seen yet
 * has no resolvable role, and stamping `forbidden_role` — TERMINAL — onto a change whose real state
 * is an ordering race would make it unreplayable precisely because its author had not arrived yet.
 * Caught by review.test.ts ("requeue resolves unknown_author once the author has synced").
 */
export async function replayRoleReason(
  client: pg.PoolClient,
  siteId: string,
  change: WireChange,
  keyring: PayloadKeyring,
  existing: StoredEntity | null,
): Promise<ReviewReason | null> {
  const role = await authorCurrentRole(client, siteId, change.authorId)
  // No account row: the server does not know this person's role yet. Retryable, like the
  // `unknown_author` the author gate gives a change whose `User` has not synced.
  if (role === null) return 'unknown_author'
  // The author's CURRENT exceptions, resolved live like their role — so a right withdrawn after the
  // change was authored still parks it on replay.
  const overrides = await loadUserOverrides(client, siteId, change.authorId, keyring)
  const accounts = touchesUserAccount(change)
    ? await loadAccounts(client, siteId, [change.entityId])
    : new Map<string, HeldAccount>()
  return writeAuthzReason(
    role,
    overrides,
    change,
    heldPolicedValues(change, accounts, existing),
    change.authorId,
  )
}

/**
 * The write-authorization reason to park `change` under for a `role`, or null when it is allowed.
 *
 * TWO gates, both fail-closed:
 *  1. `canWriteEntity` — may this person write this entity TYPE at all (`forbidden_role`): their role
 *     with their EXCEPTIONS applied, by the rule the workstation applies. `/push` is directly
 *     callable, so a Physician whose `prescription:write` was withdrawn could otherwise still push the
 *     very entity the exception forbids; and a nurse given the till would otherwise collect payments
 *     that never leave their workstation. What an exception can add is a closed list (ADR 0015).
 *  2. `forbiddenFieldTransition` — does the patch mutate a PRIVILEGED field the role may not set — a
 *     separation-of-duties act like signing a radiology report or changing an account's role
 *     (`forbidden_field`)? Server-side because "browser control is not a control": `/push` is
 *     directly callable, so an `imaging:write` holder could otherwise forge an `imaging:report`
 *     signature via a crafted LWW delta whose patch sets `status: 'reported'` directly. `held` carries
 *     what the server already holds for a `whenChanged` field (the account's role, a visit's mark),
 *     so repeating an unchanged state is not mistaken for granting one.
 *
 * Applied on BOTH write paths — the push loop (with the pushing session's role AND exceptions) and the
 * replay path (with the author's CURRENT role and exceptions, via {@link replayRoleReason}). A gate
 * enforced on one path only is not a gate: a change parked for a retryable reason must not slip a
 * privileged field — or a withdrawn right — through on replay. No right a privileged field
 * asks for can be granted by an exception; one can be withdrawn.
 */
export function writeAuthzReason(
  role: string | null,
  overrides: PermissionOverrides,
  change: WireChange,
  held: Record<string, unknown> | null,
  actorId: string | null,
): ReviewReason | null {
  if (!canWriteEntity(role, change.entityType, overrides)) return 'forbidden_role'
  if (forbiddenFieldTransition(role, change, held, actorId, overrides)) return 'forbidden_field'
  return null
}

/**
 * Patient push patches from a partial-access role (front desk / technical support) must not carry
 * a workstation `enc` or fields their pull withholds. Otherwise a newer incomplete seal wins on
 * entity HLC and every later full-access hydrate restores the hollow envelope.
 */
export function patientChangeForRole(
  role: string | null,
  change: WireChange,
  overrides?: PermissionOverrides | null,
): WireChange {
  if (change.entityType !== 'Patient') return change
  const access = patientAccessForRole(role, overrides)
  if (patientAccessIsFull(access)) return change
  return {
    ...change,
    patch: projectPatientPatchForAccess(change.patch, access),
  }
}
