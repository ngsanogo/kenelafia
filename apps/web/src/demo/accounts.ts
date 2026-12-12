import { loadSite, type AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { addUser, setAccessEnd } from '@/auth/userManagement'
import { facilityToday } from '@/auth/accessEnd'
import { findUserByUsername, sessionCan } from '@/auth/session'
import { PROGRAM_CATALOG } from '@/clinical/catalog'
import { updateSiteSettings } from '@/repo/siteSettings'
import { seedStartupMotivesAndTariffs } from '@/agenda/startupAgenda'
import { appointmentTypeLabel } from '@/ui/appointment/appointmentLabels'
import { listAgendas, saveAgenda } from '@/repo/practitionerAgendas'
import {
  DEFAULT_BOOKING_POLICY,
  type IsoWeekday,
  type Specialty,
  type WeeklyRange,
} from '@kenelafia/api-contract'
import { SINGLETON } from '@kenelafia/domain/identity'
import { addCalendarDays, nowIso } from '@/core/clock'
import { deterministicUuid } from '@/core/ids'
import {
  DEMO_ACCOUNTS_VERSION,
  DEMO_CREDENTIALS,
  DEMO_ROLE_ACCOUNTS,
  demoFacilityCopy,
  type DemoFacilityDef,
} from './config'
import { S, fmt } from '@/i18n'

export interface DemoAccountsResult {
  created: number
  policies: number
}

/** All clinical programs + contact + module entitlements of the demo practice. */
export async function ensureDemoSiteConfig(
  rt: AppRuntime,
  admin: Session,
  facility: DemoFacilityDef,
): Promise<void> {
  // The demo texts its patients — onto its own demo phone — and shows itself in the
  // public directory with a page worth reading. Set once: a change made in the demo's
  // Settings stays.
  const current = await loadSite(rt.db)
  const copy = demoFacilityCopy(facility.id)
  await updateSiteSettings(
    rt.db,
    {
      ...(current?.booking
        ? {}
        : {
            booking: {
              ...DEFAULT_BOOKING_POLICY,
              enabled: true,
              directoryListed: true,
              presentation: copy.publicPresentation,
              accessInfo: copy.publicAccess,
              paymentMethods: ['cash', 'mobile-money', 'insurance'],
              languages: ['fr', 'en'],
            },
          }),
      ...(current?.sms
        ? {}
        : {
            sms: {
              enabled: true,
              leadHours: [24, 2],
              confirmation: S.sms.defaultConfirmation,
              reminder: S.sms.defaultReminder,
              offer: S.sms.defaultOffer,
              recall: S.sms.defaultRecall,
            },
          }),
      enabledPrograms: PROGRAM_CATALOG.map((p) => p.id),
      address: facility.address,
      city: facility.city,
      phone: facility.phone,
      cpnSchedule: facility.cpnSchedule,
      termDays: facility.termDays,
      moduleFlags: facility.moduleFlags,
    },
    admin.user.role,
  )
}

/**
 * The id of a demo staff account in a facility, the same on every browser: deterministic from
 * `siteId` and `username`, so two browsers setting up the same facility concurrently create the
 * same account instead of two that collide once they reach the server.
 */
function demoAccountUserId(siteId: string, username: string): Promise<string> {
  return deterministicUuid(siteId, 'demo-account', username)
}

/**
 * Creates one account per consultation demo job, once per facility: an account this browser holds
 * already — pulled from the facility or created here, under whatever identifier it carries now — is
 * never created again, and one created concurrently elsewhere carries the same id.
 */
export async function ensureDemoAccounts(rt: AppRuntime, admin: Session): Promise<DemoAccountsResult> {
  const marker = (await rt.db.singletons.get(SINGLETON.demoAccounts)) as { version?: number } | undefined
  if (marker?.version === DEMO_ACCOUNTS_VERSION) {
    return { created: 0, policies: 0 }
  }

  let created = 0
  let policies = 0

  for (const account of DEMO_ROLE_ACCOUNTS) {
    const id = await demoAccountUserId(admin.ctx.siteId, account.username)
    if (await rt.repos.users.getIncludingDeleted(id)) continue
    if (await findUserByUsername(rt, account.username)) continue

    const result = await addUser(rt, admin, DEMO_CREDENTIALS.password, {
      id,
      name: account.name,
      username: account.username,
      role: account.role,
      password: DEMO_CREDENTIALS.password,
    })
    if (!result.ok) {
      throw new Error(
        fmt(S.demoPlaybook.accountCreateFailed, { username: account.username, reason: result.reason }),
      )
    }
    if (account.accessEndsInDays !== undefined) {
      const today = facilityToday(await loadSite(rt.db))
      await setAccessEnd(rt, admin, id, addCalendarDays(today, account.accessEndsInDays))
    }
    created++
  }

  await rt.db.singletons.put({
    key: SINGLETON.demoAccounts,
    version: DEMO_ACCOUNTS_VERSION,
    loadedAt: nowIso(),
  } satisfies import('@kenelafia/domain/identity').DemoAccountsSingleton)

  return { created, policies }
}

/** The demo clinicians patients may book online, with the specialty their public page shows. */
const DEMO_AGENDAS: readonly { username: string; specialty: Specialty; saturday: boolean }[] = [
  { username: 'medecin', specialty: 'general-practice', saturday: true },
  { username: 'sagefemme', specialty: 'midwifery', saturday: false },
  { username: 'infirmier', specialty: 'nursing', saturday: false },
]

/**
 * The demo's agenda: the standard motives (priced), and weekday hours for each demo
 * clinician, open to online booking, so the public booking page and the desk's next free time have
 * something to show. Skips what the facility already has — another browser may have set it up.
 */
export async function ensureDemoAgenda(rt: AppRuntime, admin: Session): Promise<void> {
  await seedStartupMotivesAndTariffs(rt.db, rt.repos, admin.ctx, appointmentTypeLabel, {
    priceMotives: sessionCan(admin, 'billing:manage') && sessionCan(admin, 'billing:tariffs'),
  })
  const agendas = await listAgendas(rt.repos)
  for (const demo of DEMO_AGENDAS) {
    const user = await findUserByUsername(rt, demo.username)
    if (!user || agendas.has(user.id)) continue
    const weekdays: readonly IsoWeekday[] = demo.saturday ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5]
    await saveAgenda(
      rt.repos,
      user.id,
      {
        onlineBookable: true,
        acceptsNewPatients: true,
        specialty: demo.specialty,
        stepMinutes: 15,
        weekly: weekdays.flatMap((weekday): WeeklyRange[] =>
          weekday === 6
            ? [{ weekday, start: '08:00', end: '12:00' }]
            : [
                { weekday, start: '08:00', end: '12:00' },
                { weekday, start: '14:00', end: '17:00' },
              ],
        ),
      },
      admin.ctx,
    )
  }
}
