import { Hono } from 'hono'
import type pg from 'pg'
import {
  validateFacilityAccessAuditQuery,
  validateSiteConfigPatch,
  validateSiteSecurityPatch,
} from '@kenelafia/api-contract'
import { getAuth, requirePermission } from '../../auth/auth.js'
import {
  exportFacilityAccessAuditCsv,
  listFacilityAccessAudit,
  listFacilityDevices,
  regenerateInstallationKey,
  revokeFacilityDevice,
  updateSiteConfig,
  updateSiteSecurity,
} from '../service.js'
import { problem, validationProblem } from '../../runtime/problem.js'
import { getKeyVault, publishKeyVault } from '../keyVault.js'
import { getPersonSession } from '../../auth/personSessionScope.js'
import { requireFreshAuth } from '../../auth/personSession.js'
import { accessAuditSessionId } from '../../audit/accessAuditDigest.js'
import { forgetDirectoryCard } from '../../booking/directory.js'

export function createFacilitySiteAdminRoutes(pool: pg.Pool): Hono {
  const authed = new Hono()

  authed.patch('/security', async (c) => {
    const denied = await requirePermission(c, 'settings:write')
    if (denied) return denied
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    const auth = getAuth(c)
    const raw: unknown = await c.req.json().catch(() => undefined)
    // Strict shape validation, exactly like the sibling `/site-config` route: a non-boolean value
    // must be refused with 422, never merged into sites.security_settings (it would brick every
    // login for the whole site — see validateSiteSecurityPatch).
    const validated = validateSiteSecurityPatch(raw)
    if (!validated.ok) {
      return validationProblem(c, [{ field: validated.field, code: 'validation.invalid_format' }])
    }
    const result = await updateSiteSecurity(pool, auth.siteId, validated.patch)
    if (!result.ok) return problem(c, result.code)
    return c.json({ security: result.security, serverTime: new Date().toISOString() })
  })

  // Post-provisioning site configuration: the server home for fields that must not live only in
  // one workstation's local singleton. Same guards as `/security`: a live person-session and
  // `settings:write` (the administrator), so a role without it is refused fail-closed rather than
  // diverging silently. The body is strictly shape-validated before write.
  authed.patch('/site-config', async (c) => {
    const denied = await requirePermission(c, 'settings:write')
    if (denied) return denied
    const auth = getAuth(c)
    const raw: unknown = await c.req.json().catch(() => undefined)
    const validated = validateSiteConfigPatch(raw)
    if (!validated.ok) {
      return validationProblem(c, [{ field: validated.field, code: 'validation.invalid_format' }])
    }
    const result = await updateSiteConfig(pool, auth.siteId, validated.patch)
    if (!result.ok) return problem(c, result.code)
    // The booking policy and the clock decide the directory's first free time.
    forgetDirectoryCard(auth.siteId)
    return c.json({
      config: result.config,
      serverTime: new Date().toISOString(),
    })
  })

  // The facility key vault: every signed-in member reads the wraps (their own opens the
  // facility's key on a new workstation); `publishKeyVault` decides who may change which entry.
  authed.get('/key-vault', async (c) => {
    const auth = getAuth(c)
    if (!auth.userId) return problem(c, 'auth.role_required')
    const result = await getKeyVault(pool, auth.siteId)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  authed.put('/key-vault', async (c) => {
    const auth = getAuth(c)
    if (!auth.userId) return problem(c, 'auth.role_required')
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return validationProblem(c, [{ field: 'body', code: 'validation.invalid_type' }])
    }
    const body = raw as { vault?: unknown; baseVersion?: unknown }
    const result = await publishKeyVault(
      pool,
      auth.siteId,
      { userId: auth.userId, role: auth.role },
      { vault: body.vault, baseVersion: body.baseVersion },
    )
    if (result.ok) return c.json(result.body)
    if (result.code === 'validation.failed') {
      return validationProblem(c, [{ field: 'vault', code: 'validation.invalid_format' }])
    }
    // A conflict sends the workstation back to GET, merge its own changes, and publish again.
    return problem(c, result.code)
  })

  authed.post('/regenerate-installation-key', async (c) => {
    // The installation key enrols new devices — an enrollment/sync administration act (admin:sync).
    const denied = await requirePermission(c, 'admin:sync')
    if (denied) return denied
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    const auth = getAuth(c)
    const body = await regenerateInstallationKey(pool, auth.siteId)
    if (!body) return problem(c, 'site.not_found')
    return c.json(body)
  })

  authed.get('/devices', async (c) => {
    // The device inventory is a sync-administration surface (admin:sync).
    const denied = await requirePermission(c, 'admin:sync')
    if (denied) return denied
    const auth = getAuth(c)
    const body = await listFacilityDevices(pool, auth.siteId)
    return c.json(body)
  })

  authed.delete('/devices/:deviceId', async (c) => {
    // Revoking another workstation is a sync-administration act (admin:sync) — cross-station DoS
    // surface, so fail-closed on the exact IT permission.
    const denied = await requirePermission(c, 'admin:sync')
    if (denied) return denied
    const auth = getAuth(c)
    const deviceId = c.req.param('deviceId').trim()
    // Deleting the device row also drops every "remember this workstation" row it carried
    // (`device_mfa_trust` cascades on `devices`): a revoked workstation is challenged
    // again if it is ever re-enrolled.
    const ok = await revokeFacilityDevice(pool, auth.siteId, deviceId)
    if (!ok) return problem(c, 'device.not_found')
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  // Read back the central access journal — admin only. Filters by period /
  // user / action / dossier; every successful read writes `journal.view` in the same transaction.
  authed.get('/access-audit', async (c) => {
    // Reading the access journal is a governance act (admin:access), named apart from the
    // sync/settings gates above so the table can give it to a governance role without IT acts.
    const denied = await requirePermission(c, 'admin:access')
    if (denied) return denied
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const parsed = validateFacilityAccessAuditQuery(c.req.query())
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const person = getPersonSession(c)
    const body = await listFacilityAccessAudit(
      pool,
      {
        siteId: auth.siteId,
        deviceId: auth.deviceId,
        userId: auth.userId,
        sessionId: accessAuditSessionId(person.sub, person.authTime),
      },
      parsed.value,
    )
    return c.json(body)
  })

  // CSV export of the filtered journal (ids and action codes — never `reason`). Audited as
  // `journal.export`. Same gate as the JSON read.
  authed.get('/access-audit/export', async (c) => {
    const denied = await requirePermission(c, 'admin:access')
    if (denied) return denied
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const person = getPersonSession(c)
    const stepUp = requireFreshAuth(c, person)
    if (stepUp) return stepUp
    const parsed = validateFacilityAccessAuditQuery(c.req.query())
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const { csv } = await exportFacilityAccessAuditCsv(
      pool,
      {
        siteId: auth.siteId,
        deviceId: auth.deviceId,
        userId: auth.userId,
        sessionId: accessAuditSessionId(person.sub, person.authTime),
      },
      parsed.value,
    )
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="access-audit.csv"',
        'Cache-Control': 'no-store',
      },
    })
  })

  return authed
}
