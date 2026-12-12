import type { KenelafiaDB } from '@/repo/db/schema'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import type { ProgramId } from '@kenelafia/domain/programs'
import {
  assertPermission,
  DEFAULT_CURRENCY,
  type FacilitySiteConfigPatch,
  type Role,
} from '@kenelafia/api-contract'
import { patchFacilitySiteConfig } from '@/api/facility'

/** The currency this facility counts in: its prices, invoices and payments are in it. */
export async function facilityCurrency(db: KenelafiaDB): Promise<string> {
  const site = (await db.singletons.get(SINGLETON.site)) as SiteSingleton | undefined
  return site?.currency ?? DEFAULT_CURRENCY
}

type SiteSettingsPatch = Partial<
  Pick<
    SiteSingleton,
    | 'name'
    | 'address'
    | 'city'
    | 'phone'
    | 'cpnSchedule'
    | 'termDays'
    | 'enabledPrograms'
    | 'moduleFlags'
    | 'security'
    | 'defaultLocale'
    | 'dhis2Mapping'
    | 'agendaStartHour'
    | 'agendaEndHour'
    | 'timeZone'
    | 'callingCode'
    | 'nationalIdName'
    | 'booking'
    | 'sms'
  >
> & {
  /** `null` clears a published directory map point. */
  latitude?: number | null
  longitude?: number | null
}

/**
 * Maps the local settings patch to the server config patch. Only fields with a server home are
 * carried: `name` has no post-provisioning edit path, `security` has its own dual-write route
 * (`patchFacilitySecurity`), and `moduleFlags` are operator-only (platform console) — all three are
 * excluded. `enabledPrograms` is renamed to `enabledProgrammes` (the wire spelling). Returns `{}`
 * when the patch touches no server-homed field, so the caller can skip the network round-trip.
 */
function toSiteConfigPatch(patch: SiteSettingsPatch): FacilitySiteConfigPatch {
  const out: FacilitySiteConfigPatch = {}
  if (patch.cpnSchedule !== undefined) out.cpnSchedule = patch.cpnSchedule
  if (patch.termDays !== undefined) out.termDays = patch.termDays
  if (patch.enabledPrograms !== undefined) out.enabledProgrammes = patch.enabledPrograms
  if (patch.address !== undefined) out.address = patch.address
  if (patch.city !== undefined) out.city = patch.city
  if (patch.phone !== undefined) out.phone = patch.phone
  if (patch.latitude !== undefined) out.latitude = patch.latitude
  if (patch.longitude !== undefined) out.longitude = patch.longitude
  if (patch.defaultLocale !== undefined) out.defaultLocale = patch.defaultLocale
  if (patch.dhis2Mapping !== undefined) out.dhis2Mapping = patch.dhis2Mapping
  if (patch.agendaStartHour !== undefined) out.agendaStartHour = patch.agendaStartHour
  if (patch.agendaEndHour !== undefined) out.agendaEndHour = patch.agendaEndHour
  if (patch.timeZone !== undefined) out.timeZone = patch.timeZone
  if (patch.callingCode !== undefined) out.callingCode = patch.callingCode
  if (patch.nationalIdName !== undefined) out.nationalIdName = patch.nationalIdName
  if (patch.booking !== undefined) out.booking = patch.booking
  if (patch.sms !== undefined) out.sms = patch.sms
  return out
}

/**
 * Updates site configuration (singleton) and dual-writes it to the server home.
 *
 * The local write is atomic and authoritative on this workstation (offline-first); the server push
 * is best-effort — `patchFacilitySiteConfig` no-ops when the workstation is unenrolled/offline or
 * the session holds no person (fail-closed on the server); config then converges on peers' next
 * login. A real HTTP error still propagates after the local write commits, so the UI can surface
 * "saved locally, sync failed".
 */
export async function updateSiteSettings(
  db: KenelafiaDB,
  patch: SiteSettingsPatch,
  role: Role,
): Promise<SiteSingleton> {
  // Every site settings write is reserved to the administrator.
  assertPermission(role, 'settings:write')
  // Get and put live in one 'rw' transaction, so concurrent settings writes are serialized by
  // IndexedDB instead of clobbering each other. The network push stays outside this transaction:
  // an awaited fetch inside a Dexie `rw` transaction aborts it (PrematureCommitError).
  const next = await db.transaction('rw', db.singletons, async () => {
    const current = (await db.singletons.get(SINGLETON.site)) as SiteSingleton | undefined
    if (!current) throw new Error('Site not configured.')
    // Omit `undefined` the way Repository.stripProtected does: a clearable* no-op must not
    // wipe an existing contact line via object spread (`{ ...current, address: undefined }`).
    // `null` on latitude/longitude deletes the published map point.
    const updated: SiteSingleton = { ...current }
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue
      if ((k === 'latitude' || k === 'longitude') && v === null) {
        delete updated[k]
        continue
      }
      ;(updated as unknown as Record<string, unknown>)[k] = v
    }
    await db.singletons.put(updated)
    return updated
  })
  const configPatch = toSiteConfigPatch(patch)
  if (Object.keys(configPatch).length > 0) {
    await patchFacilitySiteConfig(next.siteId, configPatch)
  }
  return next
}

export async function saveEnabledPrograms(
  db: KenelafiaDB,
  programs: ProgramId[],
  role: Role,
): Promise<SiteSingleton> {
  return updateSiteSettings(db, { enabledPrograms: programs }, role)
}

/** Saves facility contact details (printed document header and directory map point). */
export async function saveSiteContact(
  db: KenelafiaDB,
  contact: Pick<SiteSingleton, 'address' | 'city' | 'phone'> & {
    latitude?: number | null
    longitude?: number | null
  },
  role: Role,
): Promise<SiteSingleton> {
  return updateSiteSettings(db, contact, role)
}
