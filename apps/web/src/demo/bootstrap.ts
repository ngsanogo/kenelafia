import Dexie from 'dexie'
import { openDb } from '@/repo/db/schema'
import { createRuntime, loadSite, type AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { AuthenticatedSession, Session } from '@/auth/session'
import { authenticate, sessionCan } from '@/auth/session'
import { loginWithFacility } from '@/auth/facilitySession'
import { logFailure } from '@/telemetry/consoleSafe'
import { enroll, AlreadyEnrolledError } from '@/auth/enrollment'
import { ensureServerEnrollment } from '@/sync/engine'
import { syncNow } from '@/sync/syncNow'
import { publishPendingKeyVault } from '@/auth/keyVaultSync'
import { clearAllSyncTokens } from '@/sync/config'
import { adoptDemoCohortIfPresent, seedDemoData, type DemoSeedResult } from '@/demo/demoSeed'
import { DEMO_BACKGROUND_PATIENTS } from '@kenelafia/domain/demoData'
import { loadActivePatients } from '@/repo/patientIndex'
import { registerWorkspace, deleteWorkspaceData, type WorkspaceEntry } from '@/app/workspaces'
import { nowIso, nowLocalDateTimeIso } from '@/core/clock'
import {
  DEMO_BOOTSTRAP_VERSION,
  DEMO_BOOTSTRAP_VERSION_KEY,
  DEMO_CREDENTIALS,
  DEMO_FACILITIES,
  demoFacilityCopy,
  demoFacilityId,
  type DemoFacilityDef,
  isDemoBootstrapEnabled,
} from './config'
import { ensureDemoAccounts, ensureDemoAgenda, ensureDemoSiteConfig } from './accounts'
import { ensureDemoToday } from './demoToday'
import { emitSyncApplied } from '@/sync/syncApplied'
import { S, fmt } from '@/i18n'

export class DemoBootstrapError extends Error {
  constructor(
    readonly code: 'auth-failed' | 'seed-failed' | 'accounts-failed' | 'bootstrap-failed',
    message: string,
  ) {
    super(message)
    this.name = 'DemoBootstrapError'
  }
}

export interface DemoSiteSessionResult {
  site: SiteSingleton
  auth: AuthenticatedSession
  enrolled: boolean
}

function bootstrapVersionOk(): boolean {
  try {
    return localStorage.getItem(DEMO_BOOTSTRAP_VERSION_KEY) === String(DEMO_BOOTSTRAP_VERSION)
  } catch {
    return false
  }
}

function markBootstrapVersion(): void {
  try {
    localStorage.setItem(DEMO_BOOTSTRAP_VERSION_KEY, String(DEMO_BOOTSTRAP_VERSION))
  } catch {
    /* private browsing — re-bootstrap next visit is harmless */
  }
}

/**
 * One sync cycle with the demo's server facility, under the administrator session the bootstrap
 * opened — and the key vault with it, so the accounts it created can open the facility's key on
 * any browser.
 */
async function syncWithFacility(rt: AppRuntime, siteId: string): Promise<void> {
  await syncNow(rt.db, siteId, rt.device.deviceId, {
    siteId,
    keyProvider: rt.keyProvider,
    readGuard: rt.readGuard,
  })
  await publishPendingKeyVault(rt.db, siteId)
}

/** Registers a facility in the workspace registry if its DB exists. */
async function registerFacilityIfPresent(facility: DemoFacilityDef): Promise<WorkspaceEntry | null> {
  if (!(await Dexie.exists(facility.dbName))) return null
  const db = openDb(facility.dbName)
  try {
    const site = await loadSite(db)
    if (!site) return null
    const entry: WorkspaceEntry = {
      dbName: facility.dbName,
      siteId: site.siteId,
      name: site.name,
      codePrefix: site.codePrefix,
      createdAt: site.createdAt,
      lastUsedAt: nowIso(),
    }
    await registerWorkspace(entry)
    return entry
  } finally {
    db.close()
  }
}

/**
 * Provisions ONE facility: enroll → admin session → patients → accounts → registry.
 * Idempotent — safe to re-run (seed version gate, account marker).
 */
export async function bootstrapDemoFacility(facility: DemoFacilityDef): Promise<WorkspaceEntry> {
  const rt = await createRuntime(facility.dbName)
  try {
    const { site, auth, enrolled } = await ensureDemoSiteAndSession(rt, facility)
    rt.keyProvider.setDek(auth.session.dek)
    // Arm the read guard from the demo admin's REAL role, exactly as App does after sign-in.
    // Seeding deliberately claims no privilege the same account would lack in the running app —
    // a system bypass here would let the demo path drift away from what users actually get.
    rt.readGuard.set({
      kind: 'session',
      ctx: {
        role: auth.session.user.role,
        permissionOverrides: auth.session.permissionOverrides,
      },
    })
    // A demo with a server facility is a workstation of it: first take what the facility
    // already holds — another browser may have provisioned it — and create only what is missing.
    const serverBacked = demoFacilityId() !== null
    if (serverBacked) {
      await syncWithFacility(rt, site.siteId)
      const pulled = await loadActivePatients(rt.db, rt.keyProvider)
      rt.patientIndex.replaceAll(pulled.patients)
      await adoptDemoCohortIfPresent(rt.db, rt.patientIndex)
    }
    await ensureDemoExhaustive(rt, auth.session, facility)
    await ensureDemoPatients(rt, auth.session)
    const { patients } = await loadActivePatients(rt.db, rt.keyProvider)
    rt.patientIndex.replaceAll(patients)
    // What this browser created reaches the facility now, not at the first sign-in.
    if (serverBacked) {
      await syncWithFacility(rt, site.siteId)
      // Person account `aissata` exists on the server; attach Konaté's chart so `/pro/compte` is full.
      const { ensureDemoPatientLink } = await import('./personAccount')
      await ensureDemoPatientLink(rt.repos, site.siteId)
    }

    if (enrolled) {
      await ensureServerEnrollment(
        { siteId: site.siteId, siteName: site.name, codePrefix: site.codePrefix },
        { deviceId: rt.device.deviceId, label: `${rt.device.label} — ${facility.codePrefix}` },
      )
    }

    const entry: WorkspaceEntry = {
      dbName: facility.dbName,
      siteId: site.siteId,
      name: site.name,
      codePrefix: site.codePrefix,
      createdAt: site.createdAt,
      lastUsedAt: nowIso(),
    }
    await registerWorkspace(entry)
    return entry
  } finally {
    rt.db.close()
  }
}

/** The provisioning under way, if any: a second caller waits for it instead of racing it. */
let provisioning: Promise<WorkspaceEntry[]> | null = null

/**
 * Provisions the consultation practice — the only facility the product demo opens.
 * Skips work when the bootstrap version matches and that database already exists.
 *
 * One provisioning at a time per page: two concurrent runs (React runs a mount effect twice in
 * development) both found no local facility and both wrote it, and the second write failed.
 */
export function bootstrapAllDemoFacilities(force = false): Promise<WorkspaceEntry[]> {
  provisioning ??= provisionAllDemoFacilities(force).finally(() => {
    provisioning = null
  })
  return provisioning
}

async function provisionAllDemoFacilities(force: boolean): Promise<WorkspaceEntry[]> {
  const facilities = DEMO_FACILITIES
  if (!force && bootstrapVersionOk()) {
    const allExist = await Promise.all(facilities.map((f) => Dexie.exists(f.dbName)))
    if (allExist.every(Boolean)) {
      const entries: WorkspaceEntry[] = []
      for (const fac of facilities) {
        const e = await registerFacilityIfPresent(fac)
        if (e) entries.push(e)
      }
      if (entries.length === facilities.length) return entries
    }
  }

  // Concurrent, not sequential. Each facility owns its Dexie database and its
  // runtime (see bootstrapDemoFacility, which closes it in `finally`), and the
  // only shared write is `registerWorkspace` — a single keyed `put`, not a
  // read-modify-write.
  //
  // The live demo provisions the one consultation cabinet.
  //
  // allSettled, not all: with `Promise.all` the first rejection is thrown while
  // the other two keep running, and THEIR failures surface later as unhandled
  // rejections pointing at no particular facility.
  const results = await Promise.allSettled(facilities.map((f) => bootstrapDemoFacility(f)))

  const entries: WorkspaceEntry[] = []
  for (const [i, result] of results.entries()) {
    // Narrowing on `status` rather than casting: `PromiseRejectedResult.reason`
    // is `any`, and a cast would hand that `any` straight into the message.
    if (result.status === 'rejected') {
      const reason: unknown = result.reason
      throw new DemoBootstrapError(
        'bootstrap-failed',
        fmt(S.demoPlaybook.bootstrapFailed, {
          siteName: demoFacilityCopy(facilities[i].id).siteName,
          reason: reason instanceof Error ? reason.message : String(reason),
        }),
      )
    }
    entries.push(result.value)
  }

  markBootstrapVersion()
  return entries
}

export async function ensureDemoSiteAndSession(
  rt: AppRuntime,
  facility: DemoFacilityDef,
): Promise<DemoSiteSessionResult> {
  let site = await loadSite(rt.db)
  let enrolled = false

  // The demo server's own facility: the production sign-in, which provisions this
  // workstation from the server on first use and binds its device token and person session.
  if (demoFacilityId()) {
    try {
      const result = await loginWithFacility(rt, site ?? null, {
        username: DEMO_CREDENTIALS.username,
        password: DEMO_CREDENTIALS.password,
      })
      return { site: result.site, auth: result.auth, enrolled: !site }
    } catch (err) {
      logFailure('demo.facilityLogin', err)
      throw new DemoBootstrapError(
        'auth-failed',
        fmt(S.demoPlaybook.loginImpossible, { siteName: demoFacilityCopy(facility.id).siteName }),
      )
    }
  }

  if (!site) {
    try {
      const result = await enroll(rt, {
        siteName: demoFacilityCopy(facility.id).siteName,
        codePrefix: facility.codePrefix,
        userName: DEMO_CREDENTIALS.userName,
        username: DEMO_CREDENTIALS.username,
        role: DEMO_CREDENTIALS.role,
        password: DEMO_CREDENTIALS.password,
        cpnSchedule: facility.cpnSchedule,
        termDays: facility.termDays,
      })
      site = result.site
      enrolled = true
    } catch (err) {
      if (err instanceof AlreadyEnrolledError) {
        site = (await loadSite(rt.db)) ?? undefined
      } else {
        throw err
      }
    }
    if (!site) throw new DemoBootstrapError('auth-failed', S.demoPlaybook.siteMissingAfterEnroll)
  }

  const auth = await authenticate(rt, site, DEMO_CREDENTIALS.username, DEMO_CREDENTIALS.password)
  if (!auth) {
    throw new DemoBootstrapError(
      'auth-failed',
      fmt(S.demoPlaybook.loginImpossible, { siteName: demoFacilityCopy(facility.id).siteName }),
    )
  }

  return { site, auth, enrolled }
}

export async function ensureDemoPatients(rt: AppRuntime, session: Session): Promise<DemoSeedResult> {
  try {
    // Another browser (or an earlier Playwright context) may already hold the facility's cohort.
    // Pull and adopt before writing: reseeding under the signed-in role parks clinical changes as
    // `forbidden_role` when that role is not a clinician (smoke on a shared server).
    const serverBacked = demoFacilityId() !== null
    if (serverBacked) {
      await syncWithFacility(rt, session.ctx.siteId)
      const { patients } = await loadActivePatients(rt.db, rt.keyProvider)
      rt.patientIndex.replaceAll(patients)
      await adoptDemoCohortIfPresent(rt.db, rt.patientIndex)
    }
    const result = await seedDemoData(rt.db, rt.repos, rt.patientIndex, session.ctx, {
      skipPatientMerge: true,
      // The live demo carries a realistic background ANC file behind the curated cases.
      backgroundCohortCount: DEMO_BACKGROUND_PATIENTS,
    })
    // Push under THIS session before a logout can hand the outbox to a cashier: `/push` authorises
    // the authenticated role, not the change's authorId (see sync apply/push).
    if (serverBacked && result.added > 0) {
      await syncWithFacility(rt, session.ctx.siteId)
    }
    return result
  } catch (err) {
    throw new DemoBootstrapError(
      'seed-failed',
      err instanceof Error ? err.message : S.demoPlaybook.seedFailed,
    )
  }
}

/**
 * The facility's settings, staff accounts and agenda: the administrator's setup, run by the
 * administrator's sign-in only (the bootstrap signs in as the administrator). Every other role
 * finds it done; running it at a secretary's sign-in would read the staff accounts she may not
 * read, since a secretary holds `agenda:configure` but not `user:manage`.
 */
export async function ensureDemoExhaustive(
  rt: AppRuntime,
  session: Session,
  facility: DemoFacilityDef,
): Promise<void> {
  if (!sessionCan(session, 'settings:write') || !sessionCan(session, 'user:manage')) return
  try {
    await ensureDemoSiteConfig(rt, session, facility)
    await ensureDemoAccounts(rt, session)
    await ensureDemoAgenda(rt, session)
    if (demoFacilityId()) await syncWithFacility(rt, session.ctx.siteId)
  } catch (err) {
    throw new DemoBootstrapError(
      'accounts-failed',
      err instanceof Error ? err.message : 'Échec de la configuration démo exhaustive.',
    )
  }
}

/**
 * Today's clinic: written once a day, whoever opens the demo first, after the accounts
 * exist. A failure leaves the rest of the demo working; it is reported, not thrown at sign-in.
 */
export async function ensureDemoTodayNow(rt: AppRuntime, session: Session): Promise<void> {
  const { created } = await ensureDemoToday(rt, session, nowLocalDateTimeIso())
  // The screens already on show read before the day was written: tell them, as a pull does.
  if (created > 0) {
    emitSyncApplied()
    // Same outbox rule as ensureDemoPatients: flush before another role can sign in on this DB.
    if (demoFacilityId()) await syncWithFacility(rt, session.ctx.siteId)
  }
}

/**
 * DEMO ONLY — throw away the local databases and rebuild them against the new server.
 *
 * `pnpm demo:clean` destroys the PostgreSQL volume but cannot touch the browser, so the next
 * `pnpm demo` leaves three IndexedDB databases holding data the server has never heard of. That
 * asymmetry is exactly what detects, and in production the right answer is to stop and let
 * a human decide, because the local copy may be the only one left.
 *
 * In the demo the local copy is worth nothing: it is synthetic data this very module can rebuild in
 * seconds. So here — and ONLY here — the correct answer is to discard and start over.
 *
 * Three independent locks keep this out of production:
 *  1. it is reachable only through the lazily-imported demo chunk (`demo/lazy.ts`);
 *  2. it re-checks the build flag itself and throws otherwise, so being called is not enough;
 *  3. it deletes ONLY the names in `DEMO_FACILITIES`, never a workspace it was handed.
 */
/** One automatic rebuild of the synthetic demo per tab, so a stuck browser database cannot block sign-in. */
const DEMO_BOOT_HEAL_KEY = 'kenelafia:demo-boot-heal'

export function clearDemoBootHeal(): void {
  try {
    globalThis.sessionStorage?.removeItem(DEMO_BOOT_HEAL_KEY)
  } catch {
    /* private mode — the next failure will try again */
  }
}

/**
 * Wipe the synthetic demo and reload, at most once per tab.
 * @returns true when a reload was started. False means the caller should show the failure.
 */
export async function recoverDemoBootFailure(): Promise<boolean> {
  const storage = globalThis.sessionStorage
  if (!storage) return false
  try {
    if (storage.getItem(DEMO_BOOT_HEAL_KEY) === '1') return false
    storage.setItem(DEMO_BOOT_HEAL_KEY, '1')
  } catch {
    return false
  }
  await healDemoDivergence()
  globalThis.location?.reload()
  return true
}

export async function healDemoDivergence(): Promise<void> {
  if (!isDemoBootstrapEnabled()) {
    throw new DemoBootstrapError(
      'bootstrap-failed',
      "healDemoDivergence n'est utilisable que dans le bundle de démonstration : il DÉTRUIT les " +
        'bases locales. Hors démo, une divergence serveur doit rester visible et bloquante.',
    )
  }

  // Tokens first: a stale token for a site that no longer exists would make the rebuilt
  // workspace re-enrol under an identity the new server has already replaced.
  clearAllSyncTokens()

  for (const facility of DEMO_FACILITIES) {
    await deleteWorkspaceData(facility.dbName)
  }
  localStorage.removeItem(DEMO_BOOTSTRAP_VERSION_KEY)

  await bootstrapAllDemoFacilities(true)
}
