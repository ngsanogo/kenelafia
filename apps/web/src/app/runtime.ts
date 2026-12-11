import { openDb, openDbWithTimeout, type KenelafiaDB } from '@/repo/db/schema'
import { installReadGuard } from '@/repo/db/readGuardMiddleware'
import { installTelemetry } from '@/telemetry/install'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { ReadGuard, SIGN_IN_SCOPE, type ReadScope } from '@/auth/readGuard'
import { PatientIndex } from '@/repo/patientIndex'
import { recoverOutbox, type RecoveryReport } from '@/repo/outbox'
import {
  SINGLETON,
  type DeviceSingleton,
  type HlcSingleton,
  type SiteSingleton,
  type VaultSingleton,
} from '@kenelafia/domain/identity'
import { HLC_ZERO, type HlcState } from '@/core/hlc'
import { newUuid } from '@/core/ids'
import { nowIso } from '@/core/clock'
import {
  initContentTrust,
  type ContentTrustResult,
  type TrustAnchorPurpose,
} from '@/clinical/contentTrust'
import { isApprovedStatus } from '@/clinical/contentPack'
import { allowsDraftClinicalContentBoot } from '@/demo/config'
import { ContentPackDevAnchorError, ContentPackUnapprovedError } from '@kenelafia/domain/errors'

/**
 * Application runtime: opened database + device identity + repositories. Assembled once at
 * startup and injected everywhere (no global mutable singleton → testable, reproducible).
 */
export interface AppRuntime {
  db: KenelafiaDB
  device: DeviceSingleton
  repos: Repositories
  /**
   * In-memory holder of the session DEK (encryption at rest), shared by all repositories.
   * Populated at login/enrollment/recovery, cleared at logout. Empty at boot: reads of sealed rows
   * fail until the session unlocks.
   */
  keyProvider: SessionKeyProvider
  /** RBAC read guard — set when session is open, cleared on logout/lock. */
  readGuard: ReadGuard
  /**
   * In-memory patient index (encryption at rest): cleartext source for search and deduplication,
   * rebuilt at unlock and purged at logout. Empty at boot.
   */
  patientIndex: PatientIndex
  /** Report of the boot recovery (outbox items requeued, journal state). */
  recovery: RecoveryReport
  /**
   * Clinical content trust verified at boot (pack signature). Safe default `draft`: until the
   * signature is proven, no threshold/dose/alert is presented as reliable (§7).
   */
  contentTrust: ContentTrustResult
}

/** Ensures a stable device identity (persistent UUID), tolerant of multi-tab races. */
export async function ensureDevice(db: KenelafiaDB): Promise<DeviceSingleton> {
  const existing = (await db.singletons.get(SINGLETON.device)) as DeviceSingleton | undefined
  if (existing) return existing
  const device: DeviceSingleton = { key: SINGLETON.device, deviceId: newUuid(), createdAt: nowIso() }
  try {
    await db.singletons.add(device)
    return device
  } catch {
    // Race: another tab created it in the meantime → we re-read the existing one.
    const winner = (await db.singletons.get(SINGLETON.device)) as DeviceSingleton | undefined
    return winner ?? device
  }
}

export async function loadSite(db: KenelafiaDB): Promise<SiteSingleton | undefined> {
  return (await db.singletons.get(SINGLETON.site)) as SiteSingleton | undefined
}

/** Site key vault (encryption at rest). Absent on an unencrypted device. */
export async function loadVault(db: KenelafiaDB): Promise<VaultSingleton | undefined> {
  return (await db.singletons.get(SINGLETON.vault)) as VaultSingleton | undefined
}

/**
 * §7 boot barrier decision: a production image must refuse to boot on a clinical content pack that
 * is not signed, unless the build is a known test bench (demo, E2E enrollment, or an explicit
 * `VITE_ALLOW_DRAFT_CONTENT`). A signed draft boots; an unsigned or broken pack does not.
 *
 * Extracted as a pure predicate so the refusal branch stays testable even though the in-place check
 * in {@link createRuntime} is gated behind `isTestMode` and never runs under Vitest.
 */
export function shouldRefuseUnapprovedContentBoot(input: {
  isProd: boolean
  isTestMode: boolean
  allowsDraft: boolean
  contentApproved: boolean
  /** Signature matches the shipped key and the bytes. Draft status is allowed to boot. */
  signedDraft: boolean
}): boolean {
  if (input.signedDraft || input.contentApproved) return false
  return input.isProd && !input.isTestMode && !input.allowsDraft
}

/**
 * A production image refuses a pack marked clinician-approved when the only key that signed it is
 * the public development key: that key can prove the bytes were not edited after signing, but not
 * that a person certified the protocol. A signed *draft* under that key still boots; the banner
 * carries the limit.
 *
 * `anchorPurpose` undefined means verification never bound an anchor; the status gate already
 * covers that case, so this predicate stays silent.
 */
export function shouldRefuseDevAnchorBoot(input: {
  isProd: boolean
  isTestMode: boolean
  allowsDraft: boolean
  anchorPurpose: TrustAnchorPurpose | undefined
  contentApproved: boolean
}): boolean {
  return (
    input.isProd &&
    !input.isTestMode &&
    !input.allowsDraft &&
    input.contentApproved &&
    input.anchorPurpose === 'development'
  )
}

export async function readHlc(db: KenelafiaDB): Promise<HlcState> {
  const rec = (await db.singletons.get(SINGLETON.hlc)) as HlcSingleton | undefined
  return rec?.state ?? HLC_ZERO
}

/**
 * @param initialScope Read scope in force until a session opens. Defaults to {@link SIGN_IN_SCOPE}
 *   — the sign-in screen may list accounts, and nothing may read the record. Callers that boot a
 *   runtime for something other than a user session (demo seeding, tooling) pass their own.
 */
export async function createRuntime(dbName: string, initialScope?: ReadScope): Promise<AppRuntime> {
  const db = openDb(dbName)
  const readGuard = new ReadGuard()
  readGuard.set(initialScope ?? SIGN_IN_SCOPE)
  // Before open: Dexie freezes its middleware stack when the database opens, and a middleware
  // installed afterwards guards nothing.
  installReadGuard(db, readGuard)
  await openDbWithTimeout(db)
  const device = await ensureDevice(db)
  // Telemetry starts as early as the database is usable — the failures worth catching (an unclean
  // restart, a crash at login) happen before there is a session, so waiting for one would lose
  // exactly the events this exists for. Never blocks boot: a failure to record is counted, not thrown.
  await installTelemetry(db)
  // Recovery before exposing the runtime to the UI: a send interrupted by an outage is requeued
  // (RecoveryTask pattern). Bounded and idempotent.
  const recovery = await recoverOutbox(db)
  const keyProvider = new SessionKeyProvider()
  const repos = makeRepositories(db, keyProvider, readGuard)
  const patientIndex = new PatientIndex()
  // §7 barrier: verifies the clinical content pack signature before exposing the runtime to the UI.
  const contentTrust = await initContentTrust()
  const bootEnv = {
    isProd: import.meta.env.PROD,
    isTestMode: import.meta.env.MODE === 'test',
    allowsDraft: allowsDraftClinicalContentBoot(),
  }
  const contentApproved = isApprovedStatus(contentTrust.status)
  if (
    shouldRefuseUnapprovedContentBoot({
      ...bootEnv,
      contentApproved,
      signedDraft: contentTrust.state === 'verified-draft',
    })
  ) {
    throw new ContentPackUnapprovedError(contentTrust.state)
  }
  if (
    shouldRefuseDevAnchorBoot({
      ...bootEnv,
      anchorPurpose: contentTrust.anchorPurpose,
      contentApproved,
    })
  ) {
    throw new ContentPackDevAnchorError(contentTrust.anchorLabel ?? 'development')
  }
  return { db, device, repos, keyProvider, readGuard, patientIndex, recovery, contentTrust }
}
