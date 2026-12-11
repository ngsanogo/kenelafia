/**
 * Opt-in public directory showcase for a hosted demo host (fictional bookable facilities +
 * example plans). No demo administrator password: clinicians on showcase sites cannot sign in.
 *
 * Distinct from `DEMO_FACILITY_ID` / `SYNC_ACCEPT_DEMO_SECRETS` (loopback-only). Set
 * `PUBLIC_DIRECTORY_SHOWCASE=true` on the demo host so `/annuaire` and `/professionnels` are not
 * empty; leave unset on a real patient-facing production instance.
 *
 * The local `pnpm demo` path seeds the same showcase via `ensureDemoFacility` — this helper is
 * only for hosted demos that must not accept demo secrets.
 */
import type pg from 'pg'
import { log } from '../runtime/observability.js'
import { ensureDemoPlans } from './demoPlans.js'
import { ensureDemoShowcase } from './demoShowcase.js'

export function publicDirectoryShowcaseEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PUBLIC_DIRECTORY_SHOWCASE === 'true'
}

export async function ensurePublicDirectoryShowcase(
  pool: pg.Pool,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (!publicDirectoryShowcaseEnabled(env)) return
  const demoFacilityId = env.DEMO_FACILITY_ID?.trim() ?? ''
  await ensureDemoShowcase(pool, demoFacilityId)
  await ensureDemoPlans(pool)
  log('info', 'public_directory_showcase_ready', {
    demoFacility: demoFacilityId || undefined,
  })
}
