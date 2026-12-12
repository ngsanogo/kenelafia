import { defaultEnabledProgramIds } from '@/clinical/catalog'
import type { AppRuntime } from '@/app/runtime'
import type { User } from '@kenelafia/domain/entities'
import {
  SINGLETON,
  isValidCodePrefix,
  sanitizeCodePrefix,
  type SiteSingleton,
  type VaultSingleton,
} from '@kenelafia/domain/identity'
import type { ProgramId } from '@kenelafia/domain/programs'
import type { SiteConfig } from '@kenelafia/api-contract'
import type { WriteContext } from '@/repo/repository'
import {
  DEFAULT_SITE_SECURITY,
  hashPassword,
  isAcceptableUsername,
  suggestUsername,
  uniqueUsername,
  type SiteSecuritySettings,
} from '@kenelafia/api-contract'
import { createSiteVault } from '@/core/keyvault'
import { ensureUserVaultWrap, publishKeyVault, resolveFacilityVault } from './keyVaultSync'
import { newUuid } from '@/core/ids'
import { nowIso } from '@/core/clock'
import { reportEvent } from '@/core/observability'
import type { FacilitySiteInfo, FacilityUserInfo } from '@kenelafia/api-contract'

/**
 * First-startup enrollment: creates the site configuration + the first caregiver, both in a single
 * transaction, so never a site without a caregiver nor the reverse.
 */
export interface EnrollmentInput {
  /** Server-assigned site id (platform provisioning). Generated locally in demo/legacy mode. */
  siteId?: string
  /** Bootstrap admin user id from server provisioning. Generated locally in demo/legacy mode. */
  userId?: string
  siteName: string
  codePrefix: string
  userName: string
  username: string
  role: User['role']
  password: string
  cpnSchedule?: SiteSingleton['cpnSchedule']
  termDays?: SiteSingleton['termDays']
  /** Recovery key on unless this is exactly `false` (anti-lockout default). */
  recoveryKeyEnabled?: boolean
}

export interface EnrollmentResult {
  site: SiteSingleton
  user: User
  /** Present only when recovery is enabled for the site. */
  recoveryKey?: string
}

export class AlreadyEnrolledError extends Error {
  readonly code = 'ALREADY_ENROLLED'
  constructor() {
    super('This workstation is already enrolled on a site.')
    this.name = 'AlreadyEnrolledError'
  }
}

export async function enroll(rt: AppRuntime, input: EnrollmentInput): Promise<EnrollmentResult> {
  const siteId = input.siteId ?? newUuid()
  const userId = input.userId ?? newUuid()
  const codePrefix = isValidCodePrefix(input.codePrefix) ? sanitizeCodePrefix(input.codePrefix) : 'STE'
  const username = input.username.trim().toLowerCase()
  if (!isAcceptableUsername(username)) {
    throw new Error('Invalid username')
  }

  const passwordHash = await hashPassword(input.password)
  // On unless explicitly `false`: without it, a forgotten password bricks the site.
  const recoveryEnabled = input.recoveryKeyEnabled !== false
  const { vault, recoveryKey } = await createSiteVault(userId, input.password, { recoveryEnabled })

  const result = await rt.db.transaction('rw', ['singletons', 'users', 'changeLog'], async () => {
    const existing = await rt.db.singletons.get(SINGLETON.site)
    if (existing) throw new AlreadyEnrolledError()

    const site: SiteSingleton = {
      key: SINGLETON.site,
      siteId,
      name: input.siteName.trim(),
      codePrefix,
      createdAt: nowIso(),
      enrolledBy: userId,
      cpnSchedule: input.cpnSchedule ?? 'FANC4',
      termDays: input.termDays ?? 280,
      enabledPrograms: defaultEnabledProgramIds(),
      // Same baseline as platform provisioning: MFA on for every new facility. The caller's
      // recovery-key choice still wins — turning recovery off is an explicit opt-out.
      security: {
        ...DEFAULT_SITE_SECURITY,
        recoveryKeyEnabled: recoveryEnabled,
      },
    }
    await rt.db.singletons.add(site)
    // A vault the server has never seen: published whole at the first sign-in that reaches it.
    await rt.db.singletons.add({ key: SINGLETON.vault, data: vault, dirty: ['*'] })

    const ctx: WriteContext = { siteId, deviceId: rt.device.deviceId, userId, role: input.role }
    const user = await rt.repos.users.create(
      {
        id: userId,
        name: input.userName.trim(),
        username,
        role: input.role,
        passwordHash,
      },
      ctx,
    )
    return { site, user, recoveryKey }
  })
  // Emitted after the commit, so a rolled-back enrolment is never counted as completed.
  reportEvent('enrollment.completed')
  return result
}

/**
 * Maps the server `SiteConfig` onto the local singleton's fields, taking only the fields the server
 * carries. The name gap is deliberate: the wire's `enabledProgrammes` (`string[]`) is narrowed by
 * the client into the singleton's `enabledPrograms` (`ProgramId[]`).
 */
export function siteFieldsFromServerConfig(config: SiteConfig | undefined): Partial<SiteSingleton> {
  const out: Partial<SiteSingleton> = {}
  // A missing config means "no server opinion": keep every local value, never crash the login.
  if (!config) return out
  if (config.cpnSchedule !== undefined) out.cpnSchedule = config.cpnSchedule
  if (config.termDays !== undefined) out.termDays = config.termDays
  if (config.enabledProgrammes !== undefined)
    out.enabledPrograms = config.enabledProgrammes as ProgramId[]
  if (config.moduleFlags !== undefined) out.moduleFlags = config.moduleFlags
  if (config.moduleEntitlements !== undefined) out.moduleEntitlements = config.moduleEntitlements
  if (config.address !== undefined) out.address = config.address
  if (config.city !== undefined) out.city = config.city
  if (config.phone !== undefined) out.phone = config.phone
  // Pair arrives together or not at all — parseSiteConfig drops a lone coordinate.
  if (config.latitude !== undefined) out.latitude = config.latitude
  if (config.longitude !== undefined) out.longitude = config.longitude
  if (config.defaultLocale !== undefined) out.defaultLocale = config.defaultLocale
  if (config.dhis2Mapping !== undefined) out.dhis2Mapping = config.dhis2Mapping
  // The pair arrives together or not at all — parseSiteConfig drops a lone/inverted window.
  if (config.agendaStartHour !== undefined) out.agendaStartHour = config.agendaStartHour
  if (config.agendaEndHour !== undefined) out.agendaEndHour = config.agendaEndHour
  if (config.timeZone !== undefined) out.timeZone = config.timeZone
  if (config.callingCode !== undefined) out.callingCode = config.callingCode
  if (config.nationalIdName !== undefined) out.nationalIdName = config.nationalIdName
  if (config.currency !== undefined) out.currency = config.currency
  if (config.booking !== undefined) out.booking = config.booking
  if (config.sms !== undefined) out.sms = config.sms
  return out
}

/** Provisions local site + user + vault after successful server facility login. */
export async function ensureLocalWorkstation(
  rt: AppRuntime,
  siteInfo: FacilitySiteInfo,
  userInfo: FacilityUserInfo,
  password: string,
  role: User['role'],
): Promise<EnrollmentResult> {
  const passwordHash = await hashPassword(password)
  const username = userInfo.username.trim().toLowerCase()
  if (!isAcceptableUsername(username)) throw new Error('Invalid username')

  const recoveryEnabled = siteInfo.security.recoveryKeyEnabled === true

  // Crypto async outside the Dexie rw (same pattern as enroll()): awaiting PBKDF2 inside a
  // transaction causes PrematureCommitError.
  let vaultExisting = (await rt.db.singletons.get(SINGLETON.vault)) as VaultSingleton | undefined
  // A member this workstation's vault does not know yet: prefer minting from any local wrap this
  // password already opens (username-collision twin), then pull the server's vault (member added
  // elsewhere). `publishKeyVault` alone never creates a missing wrap.
  if (vaultExisting && !vaultExisting.data.perUser[userInfo.userId]) {
    const minted = await ensureUserVaultWrap(rt.db, userInfo.userId, password)
    if (!minted) {
      await publishKeyVault(rt.db, siteInfo.siteId, { userId: userInfo.userId, password })
      await ensureUserVaultWrap(rt.db, userInfo.userId, password)
    }
    vaultExisting = (await rt.db.singletons.get(SINGLETON.vault)) as VaultSingleton | undefined
  }
  // The facility's key, not a new one: this workstation receives the wraps the server
  // holds, or creates the facility's key when it is the first ever to sign in, and publishes it at once.
  const resolved = vaultExisting
    ? undefined
    : await resolveFacilityVault(siteInfo.siteId, userInfo.userId, password, { recoveryEnabled })
  const recoveryKey = resolved?.recoveryKey

  return rt.db.transaction('rw', ['singletons', 'users', 'changeLog'], async () => {
    let site = (await rt.db.singletons.get(SINGLETON.site)) as SiteSingleton | undefined

    if (!site) {
      if (!siteInfo.security) {
        throw new Error('Facility site security settings are required')
      }
      site = {
        key: SINGLETON.site,
        siteId: siteInfo.siteId,
        name: siteInfo.name,
        codePrefix: siteInfo.codePrefix,
        createdAt: nowIso(),
        enrolledBy: userInfo.userId,
        cpnSchedule: 'FANC4',
        termDays: 280,
        enabledPrograms: defaultEnabledProgramIds(),
        verified: siteInfo.verified,
        security: siteInfo.security,
        // Server-saved config wins over the local defaults above, so a workstation joining an
        // already-configured facility arrives with the right ANC schedule / modules.
        ...siteFieldsFromServerConfig(siteInfo.config),
      }
      await rt.db.singletons.add(site)
    } else {
      site = {
        ...site,
        name: siteInfo.name,
        codePrefix: siteInfo.codePrefix,
        verified: siteInfo.verified,
        security: siteInfo.security ?? site.security,
        enrolledBy: site.enrolledBy || userInfo.userId,
        // Merge server config over local, taking only fields the server carries: a site that
        // upgraded before ever saving config has an empty server blob, so every local value is kept
        // rather than wiped.
        ...siteFieldsFromServerConfig(siteInfo.config),
      }
      await rt.db.singletons.put(site)
    }

    if (resolved) await rt.db.singletons.add(resolved.singleton)

    const ctx: WriteContext = {
      siteId: site.siteId,
      deviceId: rt.device.deviceId,
      userId: userInfo.userId,
      role,
    }

    let user = await rt.repos.users.get(userInfo.userId)
    if (!user) {
      user = await rt.repos.users.create(
        {
          id: userInfo.userId,
          name: userInfo.name.trim(),
          username,
          role,
          passwordHash,
        },
        ctx,
      )
    } else if (!user.passwordHash) {
      user = await rt.repos.users.update(userInfo.userId, { passwordHash }, ctx)
    }

    return { site, user, recoveryKey }
  })
}

/** Resolves a unique username for a new account (suggestion + collision suffix). */
export async function resolveUsername(
  rt: AppRuntime,
  displayName: string,
  preferred?: string,
): Promise<string> {
  const users = await rt.repos.users.listActive()
  const taken = new Set(users.map((u) => u.username.toLowerCase()))
  const base = preferred?.trim() ? preferred.trim().toLowerCase() : suggestUsername(displayName)
  return uniqueUsername(base, taken)
}

/**
 * The facility's security rules as this workstation knows them, falling back to
 * `DEFAULT_SITE_SECURITY` when none are stored. A mandate implies the new-workstation check, as on
 * the server.
 */
export function siteSecurity(site: SiteSingleton | null | undefined): SiteSecuritySettings {
  const rules = site?.security ?? DEFAULT_SITE_SECURITY
  return {
    recoveryKeyEnabled: rules.recoveryKeyEnabled,
    mfaNewDeviceEnabled: rules.mfaNewDeviceEnabled || rules.mfaMandatory,
    mfaMandatory: rules.mfaMandatory,
    inactiveAccountDays: typeof rules.inactiveAccountDays === 'number' ? rules.inactiveAccountDays : 0,
  }
}

export function isRecoveryEnabled(site: SiteSingleton | null | undefined): boolean {
  return site?.security?.recoveryKeyEnabled === true
}
