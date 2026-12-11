/**
 * The facility key vault on the server: the wraps of the facility's one data key, so a
 * workstation a member signs in to for the first time opens the facility's records instead of
 * minting a key of its own. The server stores the wraps and never opens them.
 *
 * A publication is compare-and-set on `version`: a workstation that changed its vault against an
 * older version is answered `keyvault.conflict`, reads the current one, merges its own changes over
 * it (`mergeVaultChanges`) and publishes again. A member may rewrap the key under their own password;
 * every other change is for whoever manages accounts (`mayChangeVaultEntries`).
 */
import type pg from 'pg'
import {
  can,
  changedVaultEntries,
  isRole,
  mayChangeVaultEntries,
  parseFacilityKeyVault,
  type FacilityKeyVault,
  type FacilityKeyVaultResponse,
  type ProblemCode,
} from '@kenelafia/api-contract'
import { withTenant } from '../db/db.js'

type Outcome = { ok: true; body: FacilityKeyVaultResponse } | { ok: false; code: ProblemCode }

async function readVault(
  client: pg.PoolClient,
  siteId: string,
  forUpdate: boolean,
): Promise<FacilityKeyVaultResponse | null> {
  const { rows } = await client.query<{ vault: unknown; version: number }>(
    `SELECT vault, version FROM facility_key_vaults WHERE site_id = $1${forUpdate ? ' FOR UPDATE' : ''}`,
    [siteId],
  )
  const row = rows[0]
  if (!row) return null
  const vault = parseFacilityKeyVault(row.vault)
  // Written only through `publishKeyVault`, which parses first: anything else was tampered with.
  if (!vault) throw new Error('Stored facility key vault is malformed.')
  return { vault, version: row.version }
}

export async function getKeyVault(pool: pg.Pool, siteId: string): Promise<Outcome> {
  const current = await withTenant(pool, siteId, (client) => readVault(client, siteId, false))
  return current ? { ok: true, body: current } : { ok: false, code: 'keyvault.not_found' }
}

function managesAccounts(role: string | null): boolean {
  return role !== null && isRole(role) && (can(role, 'user:manage') || can(role, 'admin:users'))
}

export async function publishKeyVault(
  pool: pg.Pool,
  siteId: string,
  caller: { userId: string; role: string | null },
  raw: { vault: unknown; baseVersion: unknown },
): Promise<Outcome> {
  const vault: FacilityKeyVault | null = parseFacilityKeyVault(raw.vault)
  const baseVersion = raw.baseVersion
  if (!vault || typeof baseVersion !== 'number' || !Number.isInteger(baseVersion) || baseVersion < 0) {
    return { ok: false, code: 'validation.failed' }
  }
  return withTenant(pool, siteId, async (client) => {
    const current = await readVault(client, siteId, true)
    if ((current?.version ?? 0) !== baseVersion) {
      return {
        ok: false as const,
        code: current ? ('keyvault.conflict' as const) : ('keyvault.not_found' as const),
      }
    }
    const changed = changedVaultEntries(current?.vault ?? null, vault)
    // Creating the facility's vault is the first member's act: their own wrap, nothing else.
    if (!mayChangeVaultEntries(changed, caller.userId, managesAccounts(caller.role))) {
      return { ok: false as const, code: 'keyvault.forbidden' as const }
    }
    const version = baseVersion + 1
    if (current) {
      await client.query(
        `UPDATE facility_key_vaults SET vault = $2, version = $3, updated_at = now(), updated_by = $4
          WHERE site_id = $1`,
        [siteId, JSON.stringify(vault), version, caller.userId],
      )
    } else {
      // Two workstations creating the facility's vault at once: the second finds the first's.
      const inserted = await client.query(
        `INSERT INTO facility_key_vaults (site_id, vault, version, updated_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (site_id) DO NOTHING`,
        [siteId, JSON.stringify(vault), version, caller.userId],
      )
      if (!inserted.rowCount) return { ok: false as const, code: 'keyvault.conflict' as const }
    }
    return { ok: true as const, body: { vault, version } }
  })
}
