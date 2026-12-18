/**
 * Facility DEK wraps as they travel through the server. One DEK per facility; each member's
 * password (and optional recovery) wraps it so a new workstation receives the same key instead of
 * minting another. The server is a mailbox for opaque envelopes — it never holds a password-derived
 * key. Mismatched `keyId` is refused, not merged. Pure: shared by server and workstation.
 */

export interface VaultKeyWrap {
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string }
  iv: string
  wrapped: string
}

export interface FacilityKeyVault {
  keyId: string
  perUser: Record<string, VaultKeyWrap>
  recovery?: VaultKeyWrap
}

export interface FacilityKeyVaultResponse {
  vault: FacilityKeyVault
  version: number
}

export interface FacilityKeyVaultPutRequest {
  vault: FacilityKeyVault
  /** The version the change was made against; 0 creates the facility's vault. */
  baseVersion: number
}

/** A facility does not have more members than this; a bigger vault is not one. */
export const KEY_VAULT_MAX_MEMBERS = 500

const BASE64 = /^[A-Za-z0-9+/=_-]{8,1024}$/
const KEY_ID = /^[A-Za-z0-9-]{8,64}$/
const USER_ID = /^[A-Za-z0-9-]{1,64}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** A key wrap, strictly: the four fields a workstation writes, well formed, nothing else. */
export function parseVaultKeyWrap(raw: unknown): VaultKeyWrap | null {
  if (
    !isRecord(raw) ||
    Object.keys(raw)
      .sort((a, b) => a.localeCompare(b))
      .join(',') !== 'iv,kdf,wrapped'
  )
    return null
  const kdf = raw.kdf
  if (
    !isRecord(kdf) ||
    Object.keys(kdf)
      .sort((a, b) => a.localeCompare(b))
      .join(',') !== 'hash,iterations,name,salt'
  )
    return null
  if (kdf.name !== 'PBKDF2' || kdf.hash !== 'SHA-256') return null
  if (typeof kdf.iterations !== 'number' || !Number.isInteger(kdf.iterations)) return null
  if (kdf.iterations < 1 || kdf.iterations > 10_000_000) return null
  if (typeof kdf.salt !== 'string' || !BASE64.test(kdf.salt)) return null
  if (typeof raw.iv !== 'string' || !BASE64.test(raw.iv)) return null
  if (typeof raw.wrapped !== 'string' || !BASE64.test(raw.wrapped)) return null
  return {
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: kdf.iterations, salt: kdf.salt },
    iv: raw.iv,
    wrapped: raw.wrapped,
  }
}

/** A facility key vault, strictly, or `null`. */
export function parseFacilityKeyVault(raw: unknown): FacilityKeyVault | null {
  if (!isRecord(raw)) return null
  if (Object.keys(raw).some((key) => key !== 'keyId' && key !== 'perUser' && key !== 'recovery')) {
    return null
  }
  if (typeof raw.keyId !== 'string' || !KEY_ID.test(raw.keyId)) return null
  if (!isRecord(raw.perUser)) return null
  const members = Object.entries(raw.perUser)
  if (members.length === 0 || members.length > KEY_VAULT_MAX_MEMBERS) return null
  const perUser: Record<string, VaultKeyWrap> = {}
  for (const [userId, wrap] of members) {
    if (!USER_ID.test(userId)) return null
    const parsed = parseVaultKeyWrap(wrap)
    if (!parsed) return null
    perUser[userId] = parsed
  }
  let recovery: VaultKeyWrap | undefined
  if (raw.recovery !== undefined) {
    const parsed = parseVaultKeyWrap(raw.recovery)
    if (!parsed) return null
    recovery = parsed
  }
  return { keyId: raw.keyId, perUser, ...(recovery ? { recovery } : {}) }
}

function sameWrap(a: VaultKeyWrap | undefined, b: VaultKeyWrap | undefined): boolean {
  if (!a || !b) return a === b
  return (
    a.iv === b.iv &&
    a.wrapped === b.wrapped &&
    a.kdf.salt === b.kdf.salt &&
    a.kdf.iterations === b.kdf.iterations
  )
}

/**
 * Which entries a change touches: the members whose wrap was added, replaced or removed, and
 * `'recovery'` when the recovery wrap moved. A key change (another `keyId`) touches everything and
 * is reported as `null`.
 */
export function changedVaultEntries(
  before: FacilityKeyVault | null,
  after: FacilityKeyVault,
): string[] | null {
  if (before && before.keyId !== after.keyId) return null
  const changed = new Set<string>()
  const ids = new Set([...Object.keys(before?.perUser ?? {}), ...Object.keys(after.perUser)])
  for (const id of ids) {
    if (!sameWrap(before?.perUser[id], after.perUser[id])) changed.add(id)
  }
  if (!sameWrap(before?.recovery, after.recovery)) changed.add('recovery')
  return [...changed].sort((a, b) => a.localeCompare(b))
}

/**
 * Non-admins may only change their own wrap. Others' wraps and recovery are admin-only — the
 * server cannot verify a wrap opens, so this keeps a member from locking colleagues out.
 */
export function mayChangeVaultEntries(
  changed: readonly string[] | null,
  callerUserId: string,
  callerManagesAccounts: boolean,
): boolean {
  if (callerManagesAccounts) return true
  if (changed === null) return false
  return changed.every((entry) => entry === callerUserId)
}

/**
 * Lay a workstation's own changes over the server's vault: the server's wraps for every member,
 * except the entries this workstation changed since it last published (`dirty`), which keep the
 * workstation's value — a removed member stays removed.
 */
export function mergeVaultChanges(
  server: FacilityKeyVault,
  local: FacilityKeyVault,
  dirty: readonly string[],
): FacilityKeyVault {
  const perUser = { ...server.perUser }
  let recovery = server.recovery
  for (const entry of dirty) {
    if (entry === 'recovery') {
      recovery = local.recovery
      continue
    }
    const wrap = local.perUser[entry]
    if (wrap) perUser[entry] = wrap
    else delete perUser[entry]
  }
  return { keyId: server.keyId, perUser, ...(recovery ? { recovery } : {}) }
}
