import { type Permission, type Role, isRole, permissionsFor } from '@kenelafia/api-contract'

/**
 * The role the server last attested for a person, as this workstation heard it.
 *
 * The local `User` row is a replicated record: a pull can overwrite its role with whatever any
 * workstation last wrote, so it could hand this person a wider role at the next local sign-in. The
 * server never trusted that row — it resolves the role live on every request — so this module caps
 * this workstation's own rights enforcement with the server's last-attested role instead (see
 * {@link resolveSessionAccess}). A workstation that never signed in through the server (demo/e2e
 * bundles) has no statement and keeps the local row's role.
 *
 * `localStorage`, per facility, ids and role codes only (no patient data), named
 * `kenelafia.<what>.<siteId>` so a revoked workstation's erasure removes it (`app/revocation.ts`).
 */
const KEY_PREFIX = 'kenelafia.attestedRoles.'

function read(siteId: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(KEY_PREFIX + siteId)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, string>)
      : {}
  } catch {
    return {}
  }
}

/** Keeps the server's statement of this person's role. An unknown role code is not kept. */
export function rememberAttestedRole(siteId: string, userId: string, role: string): void {
  if (!isRole(role)) return
  const all = read(siteId)
  if (all[userId] === role) return
  all[userId] = role
  try {
    localStorage.setItem(KEY_PREFIX + siteId, JSON.stringify(all))
  } catch {
    // Storage unavailable (private window, quota): the local row's role applies, as on a
    // workstation that never heard the server — the server still checks every request itself.
  }
}

/** The role the server last attested for this person here, if any (and only a known one). */
export function attestedRole(siteId: string, userId: string): Role | undefined {
  const raw = read(siteId)[userId]
  return isRole(raw) ? raw : undefined
}

export interface SessionAccess {
  /** The role the session acts under (and shows). */
  role: Role
  /** Permissions that role holds which the other source does not: removed from the session. */
  revoke: readonly Permission[]
}

/**
 * What a session may do, from the local row's role and the server's attestation: never more than
 * either source allows.
 *
 * No attestation keeps the local role as-is. A local role no wider than the attested one (a
 * demotion by pull, or an admin's local change) also keeps it. Otherwise — a promotion written
 * elsewhere, or two incomparable roles — the effective set is the intersection of both.
 */
export function resolveSessionAccess(localRole: Role, attested: Role | undefined): SessionAccess {
  if (!attested || attested === localRole) return { role: localRole, revoke: [] }
  const attestedSet = new Set(permissionsFor(attested))
  const localSet = new Set(permissionsFor(localRole))
  if ([...localSet].every((p) => attestedSet.has(p))) return { role: localRole, revoke: [] }
  return { role: attested, revoke: [...attestedSet].filter((p) => !localSet.has(p)) }
}
