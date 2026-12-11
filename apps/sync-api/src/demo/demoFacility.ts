/**
 * The demo's facility, provisioned by the server it runs on.
 *
 * `pnpm demo` is the product stack on a laptop. The facility must exist server-side, the way the
 * platform would create one — a site row, its first administrator, verified with its time zone
 * set — or the public booking page answers `site.not_found` and nothing a patient does (book,
 * cancel, be reminded) can be shown; this is what lets the demo workstation sign in to it like any
 * facility's workstation.
 *
 * The public home lists facilities from the directory: provisioning also writes the
 * listing fields (city, address, `booking.directoryListed`) so search works before any workstation
 * has seeded. On later boots the public city / address / phone stay aligned with `.env.demo`;
 * booking and SMS settings a person changed in the demo UI stay untouched.
 *
 * Only the local demo may do this. `DEMO_FACILITY_ID` set anywhere else refuses to start: the
 * values come from `.env.demo`, which is committed, and a verified facility with a public password
 * has no business on a reachable server (`demoSecretsAccepted`: the explicit flag AND loopback-only
 * origins).
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  DEFAULT_BOOKING_POLICY,
  FIRST_ACCOUNT_ROLE,
  hashPassword,
  isTimeZone,
} from '@kenelafia/api-contract'
import { asTenant, withTenant, withTransaction } from '../db/db.js'
import { insertFacilityUserFromBootstrap } from '../facility/service.js'
import { demoSecretsAccepted } from '../runtime/runtimeConfig.js'
import { log } from '../runtime/observability.js'
import { ensureDemoShowcase } from './demoShowcase.js'
import { ensureDemoPersonAccount } from './demoPersonAccount.js'
import { ensureDemoPlans, ensureDemoSubscription } from './demoPlans.js'

export interface DemoFacilitySpec {
  siteId: string
  name: string
  codePrefix: string
  timeZone: string
  city: string
  address: string
  phone: string
  admin: { name: string; username: string; password: string }
}

const SITE_ID = /^[A-Za-z0-9_-]{1,80}$/
const CODE_PREFIX = /^[A-Z]{2,5}$/

function required(value: string | undefined, name: string): string {
  const trimmed = value?.trim()
  if (!trimmed) throw new Error(`${name} must be set when DEMO_FACILITY_ID is. Refusing to start.`)
  return trimmed
}

/** Site config the directory and the public page can already show. */
/** Sellable modules the local demo entitles so every tab is clickable (`pnpm demo`). */
const DEMO_MODULE_FLAGS = {
  pharmacy: true,
  imaging: true,
  analytics: true,
  research: true,
} as const

function demoPublicConfig(spec: DemoFacilitySpec): Record<string, unknown> {
  // Hamdallaye, where `.env.demo` puts the facility, when it names Bamako; other demo cities stay
  // text-only until Settings publishes coordinates. The showcase carries its own points.
  const bamako = spec.city.trim().toLowerCase() === 'bamako'
  return {
    timeZone: spec.timeZone,
    city: spec.city,
    address: spec.address,
    phone: spec.phone,
    ...(bamako ? { latitude: 12.6402, longitude: -8.0187 } : {}),
    // Facility Settings cannot write moduleFlags — the demo server must entitle them.
    moduleFlags: { ...DEMO_MODULE_FLAGS },
    booking: {
      ...DEFAULT_BOOKING_POLICY,
      directoryListed: true,
      paymentMethods: ['cash', 'mobile-money', 'insurance'],
      languages: ['fr', 'en'],
    },
  }
}

/** The demo facility `.env.demo` describes, or `null` when this process runs no demo facility. */
export function readDemoFacilitySpec(env: NodeJS.ProcessEnv = process.env): DemoFacilitySpec | null {
  const siteId = env.DEMO_FACILITY_ID?.trim()
  if (!siteId) return null
  if (!demoSecretsAccepted(env)) {
    throw new Error(
      'DEMO_FACILITY_ID is accepted only by the local demo (SYNC_ACCEPT_DEMO_SECRETS=true with ' +
        'loopback CORS origins). Refusing to start.',
    )
  }
  const spec: DemoFacilitySpec = {
    siteId,
    name: required(env.DEMO_FACILITY_NAME, 'DEMO_FACILITY_NAME'),
    codePrefix: required(env.DEMO_FACILITY_CODE_PREFIX, 'DEMO_FACILITY_CODE_PREFIX'),
    timeZone: required(env.DEMO_FACILITY_TIME_ZONE, 'DEMO_FACILITY_TIME_ZONE'),
    city: required(env.DEMO_FACILITY_CITY, 'DEMO_FACILITY_CITY'),
    address: required(env.DEMO_FACILITY_ADDRESS, 'DEMO_FACILITY_ADDRESS'),
    phone: required(env.DEMO_FACILITY_PHONE, 'DEMO_FACILITY_PHONE'),
    admin: {
      name: required(env.DEMO_FACILITY_ADMIN_NAME, 'DEMO_FACILITY_ADMIN_NAME'),
      username: required(env.DEMO_FACILITY_ADMIN_USERNAME, 'DEMO_FACILITY_ADMIN_USERNAME').toLowerCase(),
      password: required(env.DEMO_FACILITY_ADMIN_PASSWORD, 'DEMO_FACILITY_ADMIN_PASSWORD'),
    },
  }
  if (!SITE_ID.test(spec.siteId)) throw new Error('DEMO_FACILITY_ID is not a valid site id.')
  if (!CODE_PREFIX.test(spec.codePrefix))
    throw new Error('DEMO_FACILITY_CODE_PREFIX must be 2–5 capitals.')
  if (!isTimeZone(spec.timeZone)) throw new Error('DEMO_FACILITY_TIME_ZONE is not an IANA zone.')
  return spec
}

/**
 * Provision the demo facility once. A facility that already exists keeps its Settings — except the
 * public listing fields, filled once when still absent so the home directory is not empty on a
 * stack provisioned before those fields existed.
 */
/** The demo facility's message credit at provisioning. */
const DEMO_SMS_CREDIT = 500

export async function ensureDemoFacility(pool: pg.Pool, spec: DemoFacilitySpec | null): Promise<void> {
  if (!spec) return
  const existing = await pool.query<{ config: unknown }>('SELECT config FROM sites WHERE id = $1', [
    spec.siteId,
  ])
  if (existing.rowCount) {
    await ensureDemoPublicListing(pool, spec, existing.rows[0]?.config)
    // Re-read after the listing write: healing from the stale SELECT would drop fields that
    // helper just added. Geography is forced from `.env.demo`, since a workstation seed can stamp
    // a city that hides the cabinet from local search. Booking / SMS settings a person changed in
    // the demo UI stay untouched.
    const refreshed = await pool.query<{ config: unknown }>('SELECT config FROM sites WHERE id = $1', [
      spec.siteId,
    ])
    await healDemoPublicGeography(pool, spec, refreshed.rows[0]?.config)
    const afterGeo = await pool.query<{ config: unknown }>('SELECT config FROM sites WHERE id = $1', [
      spec.siteId,
    ])
    await healDemoModuleFlags(pool, spec.siteId, afterGeo.rows[0]?.config)
    await healDemoFacilityName(pool, spec)
    // Older demos pre-filled sync_review so Settings looked busy; the demo is the product
    // (no theater). Drop leftovers once so the badge matches production.
    await clearStagedDemoSyncReview(pool, spec.siteId)
    await ensureDemoPersonAccount(pool)
    await ensureDemoShowcase(pool, spec.siteId)
    await ensureDemoOffers(pool, spec.siteId)
    return
  }

  const adminUserId = randomUUID()
  const passwordHash = await hashPassword(spec.admin.password)
  await withTransaction(pool, async (client) => {
    const inserted = await client.query(
      `INSERT INTO sites (id, name, code_prefix, status, provisioned_at, security_settings, config, verified_at)
       VALUES ($1, $2, $3, 'active', now(), $4, $5::jsonb, now())
       ON CONFLICT (id) DO NOTHING`,
      [
        spec.siteId,
        spec.name,
        spec.codePrefix,
        // The demo is signed into by anyone trying it: no second factor is owed.
        JSON.stringify({ recoveryKeyEnabled: true, mfaNewDeviceEnabled: false, mfaMandatory: false }),
        JSON.stringify(demoPublicConfig(spec)),
      ],
    )
    // A concurrent boot provisioned it first: its administrator is already there.
    if (!inserted.rowCount) return
    await client.query(
      `INSERT INTO site_bootstrap_admins (site_id, admin_user_id, name, username, password_hash, role)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        spec.siteId,
        adminUserId,
        spec.admin.name,
        spec.admin.username,
        JSON.stringify(passwordHash),
        FIRST_ACCOUNT_ROLE,
      ],
    )
    await asTenant(client, spec.siteId, async (tenant) => {
      await insertFacilityUserFromBootstrap(tenant, spec.siteId, {
        userId: adminUserId,
        username: spec.admin.username,
        name: spec.admin.name,
        role: FIRST_ACCOUNT_ROLE,
        passwordHash,
      })
      // Message credit, so the demo's confirmations and reminders reach its demo phone.
      await tenant.query(
        `INSERT INTO sms_credit_ledger (site_id, delta, reason) VALUES ($1, $2, 'grant')`,
        [spec.siteId, DEMO_SMS_CREDIT],
      )
    })
  })
  log('info', 'demo_facility_provisioned', { site: spec.siteId })
  await ensureDemoPersonAccount(pool)
  await ensureDemoShowcase(pool, spec.siteId)
  await ensureDemoOffers(pool, spec.siteId)
}

/** The example price list, and the demo facility's contract on it. */
async function ensureDemoOffers(pool: pg.Pool, siteId: string): Promise<void> {
  await ensureDemoPlans(pool)
  await ensureDemoSubscription(pool, siteId)
}

/**
 * Drop the two synthetic sync_review rows older demos parked so Paramètres → Synchronisation
 * looked non-empty. The demo matches production: the review queue stays empty until a real
 * refusal. Scoped to the exact staged pair (reason + entity_type + op) so a real park is kept.
 */
async function clearStagedDemoSyncReview(pool: pg.Pool, siteId: string): Promise<void> {
  const deleted = await withTenant(pool, siteId, (client) =>
    client.query(
      `DELETE FROM sync_review
       WHERE site_id = $1
         AND (
           (reason = 'clinical_inplace_update' AND entity_type = 'Observation' AND op = 'update')
           OR (reason = 'forbidden_role' AND entity_type = 'Invoice' AND op = 'create')
         )`,
      [siteId],
    ),
  )
  if ((deleted.rowCount ?? 0) > 0) {
    log('info', 'demo_facility_sync_review_theater_cleared', {
      site: siteId,
      n: deleted.rowCount,
    })
  }
}

/**
 * When an older demo site has no directory listing yet, write the public fields once. Never
 * overwrites a booking policy that already names `directoryListed`.
 */
async function ensureDemoPublicListing(
  pool: pg.Pool,
  spec: DemoFacilitySpec,
  rawConfig: unknown,
): Promise<void> {
  const config =
    rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig)
      ? (rawConfig as Record<string, unknown>)
      : {}
  const booking =
    config.booking && typeof config.booking === 'object' && !Array.isArray(config.booking)
      ? (config.booking as Record<string, unknown>)
      : null
  if (booking && typeof booking.directoryListed === 'boolean') return

  const next = {
    ...config,
    city: typeof config.city === 'string' && config.city ? config.city : spec.city,
    address: typeof config.address === 'string' && config.address ? config.address : spec.address,
    phone: typeof config.phone === 'string' && config.phone ? config.phone : spec.phone,
    booking: {
      ...DEFAULT_BOOKING_POLICY,
      ...(booking ?? {}),
      directoryListed: true,
      paymentMethods: booking?.paymentMethods ?? ['cash', 'mobile-money', 'insurance'],
      languages: booking?.languages ?? ['fr', 'en'],
    },
  }
  await pool.query('UPDATE sites SET config = $2::jsonb WHERE id = $1', [
    spec.siteId,
    JSON.stringify(next),
  ])
  log('info', 'demo_facility_directory_listed', { site: spec.siteId })
}

/**
 * Keep the demo cabinet's public city / address / phone (and Bamako map point) aligned with
 * `.env.demo`. Does not touch booking or SMS settings a person may have changed in the demo UI.
 */
async function healDemoPublicGeography(
  pool: pg.Pool,
  spec: DemoFacilitySpec,
  rawConfig: unknown,
): Promise<void> {
  const config =
    rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig)
      ? (rawConfig as Record<string, unknown>)
      : {}
  const bamako = spec.city.trim().toLowerCase() === 'bamako'
  const next = {
    ...config,
    city: spec.city,
    address: spec.address,
    phone: spec.phone,
    ...(bamako ? { latitude: 12.6402, longitude: -8.0187 } : {}),
  }
  const same =
    config.city === next.city &&
    config.address === next.address &&
    config.phone === next.phone &&
    (!bamako || (config.latitude === next.latitude && config.longitude === next.longitude))
  if (same) return

  await pool.query('UPDATE sites SET config = $2::jsonb WHERE id = $1', [
    spec.siteId,
    JSON.stringify(next),
  ])
  log('info', 'demo_facility_geography_healed', { site: spec.siteId, city: spec.city })
}

/** Keep the public facility name aligned with `.env.demo` (renames without a clean). */
async function healDemoFacilityName(pool: pg.Pool, spec: DemoFacilitySpec): Promise<void> {
  const updated = await pool.query(
    `UPDATE sites SET name = $2 WHERE id = $1 AND name IS DISTINCT FROM $2`,
    [spec.siteId, spec.name],
  )
  if ((updated.rowCount ?? 0) > 0) {
    log('info', 'demo_facility_name_healed', { site: spec.siteId, name: spec.name })
  }
}

/**
 * Keep the demo facility's sellable-module entitlements on — an older stack provisioned without
 * them hid pharmacy / imaging / analytics / research while the workstation still wrote those rows
 * locally, and sync parked them as `module_disabled`.
 */
async function healDemoModuleFlags(pool: pg.Pool, siteId: string, rawConfig: unknown): Promise<void> {
  const config =
    rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig)
      ? (rawConfig as Record<string, unknown>)
      : {}
  const prev =
    config.moduleFlags && typeof config.moduleFlags === 'object' && !Array.isArray(config.moduleFlags)
      ? (config.moduleFlags as Record<string, unknown>)
      : {}
  const nextFlags = { ...prev, ...DEMO_MODULE_FLAGS }
  const same = (Object.keys(DEMO_MODULE_FLAGS) as (keyof typeof DEMO_MODULE_FLAGS)[]).every(
    (k) => prev[k] === true,
  )
  if (same) return
  await pool.query('UPDATE sites SET config = $2::jsonb WHERE id = $1', [
    siteId,
    JSON.stringify({ ...config, moduleFlags: nextFlags }),
  ])
  log('info', 'demo_facility_modules_entitled', { site: siteId })
}
