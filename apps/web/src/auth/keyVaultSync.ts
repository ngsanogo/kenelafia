/**
 * The facility key vault between this workstation and the server.
 *
 * A facility seals its records under one data key (DEK), wrapped here under each member's password
 * (`VaultSingleton`); the server keeps the same wraps. A member signing in elsewhere for the first
 * time receives the facility's key instead of minting one (`resolveFacilityVault`), and a local
 * change (member added, password reset, recovery key, member removed) reaches the other
 * workstations through `publishKeyVault`.
 *
 * The server never sees a password-derived key, only wraps it cannot open. A publication is
 * compare-and-set on the server's version; on a conflict this workstation replays its own changed
 * entries (`dirty`) over the server's vault and tries again.
 */
import {
  mergeVaultChanges,
  type FacilityKeyVault,
  type FacilityKeyVaultResponse,
} from '@kenelafia/api-contract'
import { SINGLETON, type VaultSingleton } from '@kenelafia/domain/identity'
import type { KenelafiaDB } from '@/repo/db/schema'
import { FacilityHttpError, getFacilityKeyVault, putFacilityKeyVault } from '@/api/facility'
import { createSiteVault, unwrapDekBytes, wrapDek, type VaultData } from '@/core/keyvault'
import { newUuid } from '@/core/ids'
import { reportEvent } from '@/core/observability'

/** Why this workstation cannot hold the facility's key. */
export class KeyVaultError extends Error {
  constructor(readonly reason: 'key_not_shared' | 'key_mismatch') {
    super(reason)
    this.name = 'KeyVaultError'
  }
}

/** Whole vault, as a publication: every member and the recovery wrap. */
const WHOLE_VAULT = '*'

function toWire(data: VaultData, keyId: string): FacilityKeyVault {
  return { keyId, perUser: data.perUser, ...(data.recovery ? { recovery: data.recovery } : {}) }
}

function isConflict(err: unknown): boolean {
  return err instanceof FacilityHttpError && err.code === 'keyvault.conflict'
}

async function readLocal(db: KenelafiaDB): Promise<VaultSingleton | undefined> {
  return (await db.singletons.get(SINGLETON.vault)) as VaultSingleton | undefined
}

/**
 * Mint a DEK wrap for `userId` when this workstation already holds the facility key under another
 * member's wrap that `password` opens.
 *
 * A sync username collision can leave the wrap on a passwordless twin while the authenticated row
 * holds the password and no wrap; `publishKeyVault` only syncs dirty entries, so without this mint
 * every unlock would leave a key-less session.
 *
 * @returns true when `userId` can open the vault with `password` afterwards.
 */
export async function ensureUserVaultWrap(
  db: KenelafiaDB,
  userId: string,
  password: string,
): Promise<boolean> {
  const local = await readLocal(db)
  if (!local) return false
  const existing = local.data.perUser[userId]
  if (existing && (await unwrapDekBytes(existing, password))) return true

  for (const [otherId, wrap] of Object.entries(local.data.perUser)) {
    if (otherId === userId) continue
    const dekBytes = await unwrapDekBytes(wrap, password)
    if (!dekBytes) continue
    const newWrap = await wrapDek(dekBytes, password)
    await writeLocalVault(db, { ...local.data, perUser: { ...local.data.perUser, [userId]: newWrap } }, [
      userId,
    ])
    return true
  }
  return false
}

/**
 * Store a vault this workstation changed, noting which entries changed so the next publication
 * carries them. Call it inside the transaction that made the change.
 */
export async function writeLocalVault(
  db: KenelafiaDB,
  data: VaultData,
  changed: readonly string[],
): Promise<void> {
  const current = await readLocal(db)
  const dirty = [...new Set([...(current?.dirty ?? []), ...changed])].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  )
  const singleton: VaultSingleton = { key: SINGLETON.vault, data, dirty }
  if (current?.serverVersion !== undefined) singleton.serverVersion = current.serverVersion
  await db.singletons.put(singleton)
}

export interface ResolvedVault {
  singleton: VaultSingleton
  /** Set only when this workstation created the facility's key: shown once, like enrollment. */
  recoveryKey?: string
}

/**
 * The vault a member's first sign-in on this workstation stores: the facility's, from the server,
 * when one exists — the member's own wrap must open it — or a new key, published before anything
 * is sealed with it so that a second workstation signing in at the same moment adopts this one
 * rather than racing it with its own.
 */
export async function resolveFacilityVault(
  siteId: string,
  userId: string,
  password: string,
  opts: { recoveryEnabled: boolean },
): Promise<ResolvedVault> {
  const existing = await getFacilityKeyVault(siteId)
  if (existing) return { singleton: await adopt(existing, userId, password) }

  const created = await createSiteVault(userId, password, opts)
  const keyId = created.vault.keyId ?? newUuid()
  try {
    const published = await putFacilityKeyVault(siteId, {
      vault: toWire(created.vault, keyId),
      baseVersion: 0,
    })
    return {
      singleton: {
        key: SINGLETON.vault,
        data: published.vault,
        serverVersion: published.version,
        dirty: [],
      },
      ...(created.recoveryKey ? { recoveryKey: created.recoveryKey } : {}),
    }
  } catch (err) {
    if (!isConflict(err)) throw err
    const winner = await getFacilityKeyVault(siteId)
    if (!winner) throw err
    return { singleton: await adopt(winner, userId, password) }
  }
}

async function adopt(
  server: FacilityKeyVaultResponse,
  userId: string,
  password: string,
): Promise<VaultSingleton> {
  const wrap = server.vault.perUser[userId]
  // No wrap for this member yet (added on a workstation that has not published), or one made under
  // a password this member no longer uses: the key is not theirs to open from here.
  if (!wrap || !(await unwrapDekBytes(wrap, password))) throw new KeyVaultError('key_not_shared')
  return { key: SINGLETON.vault, data: server.vault, serverVersion: server.version, dirty: [] }
}

export type PublishOutcome = 'published' | 'adopted' | 'unchanged'

/**
 * Bring this workstation's vault and the server's together: publish the entries changed here, or
 * adopt the server's when nothing changed here. A vault older than key ids learns the server's id
 * only when `proof` (a member's password) shows both open the same key.
 */
export async function publishKeyVault(
  db: KenelafiaDB,
  siteId: string,
  proof?: { userId: string; password: string },
): Promise<PublishOutcome> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const local = await readLocal(db)
    if (!local) return 'unchanged'
    const server = await getFacilityKeyVault(siteId)
    const keyId = await sameKeyId(local, server, proof)
    const dirty = local.dirty ?? []

    if (server && dirty.length === 0) {
      if (server.version === local.serverVersion) return 'unchanged'
      await settle(db, server, [])
      return 'adopted'
    }
    if (server && server.vault.keyId !== keyId) throw new KeyVaultError('key_mismatch')

    const mine = toWire(local.data, keyId)
    const vault = server ? mergeVaultChanges(server.vault, mine, entriesOf(dirty, mine)) : mine
    try {
      const result = await putFacilityKeyVault(siteId, { vault, baseVersion: server?.version ?? 0 })
      await settle(db, result, dirty)
      return 'published'
    } catch (err) {
      if (!isConflict(err)) throw err
    }
  }
  throw new FacilityHttpError(409, 'keyvault.conflict')
}

/** The entries a dirty list names, the whole-vault marker spelled out as every entry of `vault`. */
function entriesOf(dirty: readonly string[], vault: FacilityKeyVault): string[] {
  if (!dirty.includes(WHOLE_VAULT)) return [...dirty]
  return [...Object.keys(vault.perUser), 'recovery']
}

/**
 * The key id this workstation's vault names. An older vault has none: it takes the server's when a
 * member's password opens both to the same key, and is refused when the keys differ.
 */
async function sameKeyId(
  local: VaultSingleton,
  server: FacilityKeyVaultResponse | null,
  proof?: { userId: string; password: string },
): Promise<string> {
  if (local.data.keyId) return local.data.keyId
  if (!server) return newUuid()
  if (!proof) throw new KeyVaultError('key_mismatch')
  const mine = local.data.perUser[proof.userId]
  const theirs = server.vault.perUser[proof.userId]
  const a = mine ? await unwrapDekBytes(mine, proof.password) : null
  const b = theirs ? await unwrapDekBytes(theirs, proof.password) : null
  if (!a || !b || a.length !== b.length || a.some((byte, i) => byte !== b[i])) {
    throw new KeyVaultError('key_mismatch')
  }
  return server.vault.keyId
}

/**
 * Store what the server now holds, keeping any entry changed here while the publication was in
 * flight: it stays dirty and goes out next time.
 */
async function settle(
  db: KenelafiaDB,
  server: FacilityKeyVaultResponse,
  published: readonly string[],
): Promise<void> {
  await db.transaction('rw', db.singletons, async () => {
    const current = await readLocal(db)
    const remaining = (current?.dirty ?? []).filter((entry) => !published.includes(entry))
    const data =
      current && remaining.length > 0
        ? mergeVaultChanges(
            server.vault,
            toWire(current.data, server.vault.keyId),
            entriesOf(remaining, toWire(current.data, server.vault.keyId)),
          )
        : server.vault
    await db.singletons.put({
      key: SINGLETON.vault,
      data,
      serverVersion: server.version,
      dirty: remaining,
    } satisfies VaultSingleton)
  })
}

/**
 * Publish the vault entries changed on this workstation, if any — run after each sync cycle, so a
 * member added or a password reset here reaches the other workstations once the network allows.
 * Never throws: a failed publication keeps its entries dirty for the next cycle.
 */
export async function publishPendingKeyVault(db: KenelafiaDB, siteId: string): Promise<void> {
  try {
    const local = await readLocal(db)
    if (!local?.dirty?.length) return
    await publishKeyVault(db, siteId)
  } catch (err) {
    reportEvent('sync.key_vault_publish_failed', {
      errorName: err instanceof Error ? err.name : 'Other',
    })
  }
}
