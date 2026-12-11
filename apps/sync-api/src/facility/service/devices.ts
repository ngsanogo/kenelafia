import type pg from 'pg'
import type { FacilityDevicesResponse } from '@kenelafia/api-contract'
import { withTransaction } from '../../db/db.js'

export async function listFacilityDevices(
  pool: pg.Pool,
  siteId: string,
): Promise<FacilityDevicesResponse> {
  const { rows } = await pool.query<{
    id: string
    label: string | null
    enrolled_at: Date
    last_sync_at: Date | null
  }>(
    'SELECT id, label, enrolled_at, last_sync_at FROM devices WHERE site_id = $1 ORDER BY enrolled_at DESC',
    [siteId],
  )
  return {
    devices: rows.map((r) => ({
      deviceId: r.id,
      label: r.label,
      enrolledAt: r.enrolled_at.toISOString(),
      lastSyncAt: r.last_sync_at?.toISOString() ?? null,
    })),
    serverTime: new Date().toISOString(),
  }
}

/**
 * Revoke a workstation: its token stops working, and the hash is kept so the
 * workstation is told it was revoked — and erases what it holds — instead of reading an unknown token
 * and trying to enrol again. One transaction: a deleted row whose hash was not kept would be the old,
 * silent revocation.
 */
export async function revokeFacilityDevice(
  pool: pg.Pool,
  siteId: string,
  deviceId: string,
): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    await client.query(
      `INSERT INTO revoked_device_tokens (token_hash, site_id, device_id, expires_at)
       SELECT token_hash, site_id, id, expires_at FROM devices WHERE site_id = $1 AND id = $2
       ON CONFLICT (token_hash) DO NOTHING`,
      [siteId, deviceId],
    )
    const res = await client.query('DELETE FROM devices WHERE site_id = $1 AND id = $2', [
      siteId,
      deviceId,
    ])
    return (res.rowCount ?? 0) > 0
  })
}
