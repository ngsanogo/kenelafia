import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { APIRequestContext, Page } from '@playwright/test'
import { patientFr as P } from '@kenelafia/i18n/patient/fr'
import { fr } from '@kenelafia/i18n/fr'
import type { FacilityLoginResponse, FacilityUserInfo, StaffBooking } from '@kenelafia/api-contract'
import { test, expect } from '../fixtures'
import { logoutFromWorkspace, openDemoFacility, openWorkspaceNav } from '../helpers'

/**
 * Patient books on phone, manages the appointment; desk finds it to attach. Real stack only
 * (E2E_REQUIRE_API=1); seeds agenda via sync so no browser demo sync is required.
 */

/** Env value from `.env.demo` (public demo secrets). */
function demoEnv(name: string): string {
  const env = readFileSync(new URL('../../../../.env.demo', import.meta.url), 'utf8')
  const found = new RegExp(`^${name}=(.+)$`, 'm').exec(env)?.[1]?.trim()
  if (!found) throw new Error(`.env.demo sets no ${name}`)
  return found
}

interface Desk {
  siteId: string
  deviceId: string
  userId: string
  /** Administrator account as the server holds it. */
  account: FacilityUserInfo
  headers: Record<string, string>
}

async function signInDesk(request: APIRequestContext, appBase: string, siteId: string): Promise<Desk> {
  const deviceId = randomUUID()
  const res = await request.post(`${appBase}/api/v1/facility/login`, {
    data: {
      siteId,
      username: demoEnv('DEMO_FACILITY_ADMIN_USERNAME'),
      password: demoEnv('DEMO_FACILITY_ADMIN_PASSWORD'),
      deviceId,
      deviceLabel: 'E2E desk',
    },
  })
  expect(res.status(), 'the demo administrator could not sign in').toBe(200)
  const body = (await res.json()) as FacilityLoginResponse
  return {
    siteId,
    deviceId,
    userId: body.user.userId,
    account: body.user,
    headers: { Authorization: `Bearer ${body.deviceToken}`, 'X-Person-Session': body.personSession },
  }
}

/**
 * Push one entity as a workstation sync does; require `acked` — push returns 200 even when parked.
 */
async function push(
  request: APIRequestContext,
  appBase: string,
  desk: Desk,
  entityType: 'User' | 'VisitMotive' | 'PractitionerAgenda',
  fields: Record<string, unknown>,
): Promise<void> {
  // First User is the account itself (vouches for later authors) until something else has synced.
  const entityId = entityType === 'User' ? desk.userId : randomUUID()
  const changeId = randomUUID()
  const hlc = `${Date.now().toString().padStart(15, '0')}:00001:e2e`
  const res = await request.post(`${appBase}/api/v1/sync/push`, {
    headers: desk.headers,
    data: {
      siteId: desk.siteId,
      deviceId: desk.deviceId,
      changes: [
        {
          changeId,
          entityType,
          entityId,
          category: entityType === 'User' ? 'system' : 'config',
          op: 'create',
          version: 1,
          baseVersion: null,
          hlc,
          deviceId: desk.deviceId,
          siteId: desk.siteId,
          authorId: desk.userId,
          wallClock: new Date().toISOString(),
          changedFields: Object.keys(fields),
          patch: {
            id: entityId,
            kind: entityType,
            siteId: desk.siteId,
            version: 1,
            updatedAtHlc: hlc,
            deletedAt: null,
            del: 0,
            ...fields,
          },
        },
      ],
    },
  })
  const text = await res.text()
  expect(res.status(), `the desk could not push its ${entityType}: ${text}`).toBe(200)
  expect(
    (JSON.parse(text) as { acked: string[] }).acked,
    `${entityType} not applied: ${text}`,
  ).toContain(changeId)
}

/** Motive for this run plus administrator hours every day. */
async function openAgendaOnline(
  request: APIRequestContext,
  appBase: string,
  siteId: string,
): Promise<{ desk: Desk; label: string }> {
  const desk = await signInDesk(request, appBase, siteId)
  const { name, username, role } = desk.account
  await push(request, appBase, desk, 'User', { name, username, role })
  const label = `Consultation E2E ${randomUUID().slice(0, 4)}`
  await push(request, appBase, desk, 'VisitMotive', {
    label,
    durationMinutes: 30,
    audience: 'public',
    practitionerIds: [desk.userId],
    sortOrder: 0,
    active: true,
  })
  await push(request, appBase, desk, 'PractitionerAgenda', {
    practitionerId: desk.userId,
    onlineBookable: true,
    acceptsNewPatients: true,
    stepMinutes: 30,
    weekly: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '07:00', end: '20:00' })),
  })
  return { desk, label }
}

/** Letters-only name unique to this run. */
function unusedName(prefix: string): string {
  return `${prefix}${randomUUID()
    .slice(0, 6)
    .replace(/[0-9]/g, (digit) => 'ghijklmnop'[Number(digit)] ?? 'x')}`
}

/**
 * Pick a slot next week: today's first free slot can fall inside the change cutoff and manage would refuse.
 */
async function chooseATimeNextWeek(page: Page, label: string): Promise<void> {
  await page.getByRole('button', { name: P.returningNo }).click()
  await page.getByRole('button', { name: new RegExp(label) }).click()
  const firstAvailable = page.getByRole('button', { name: new RegExp(P.firstAvailable) })
  if (await firstAvailable.isVisible()) await firstAvailable.click()
  await page.getByRole('heading', { name: P.slotQuestion }).waitFor()
  await page.getByRole('button', { name: new RegExp(P.nextWeek) }).click()
  await page
    .getByRole('button', { name: /^\d{2}:\d{2}$/ })
    .first()
    .click()
}

test('a patient books on their phone, manages the appointment, and the desk sees it to attach', async ({
  page,
  request,
}) => {
  test.skip(process.env.E2E_REQUIRE_API !== '1', 'books against a real sync-api only')
  const appBase = process.env.E2E_BASE_URL ?? 'http://demo.kenelafia.localhost'
  const siteId = demoEnv('DEMO_FACILITY_ID')

  const { desk, label } = await openAgendaOnline(request, appBase, siteId)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/cabinet/${siteId}`)
  await expect(page.getByText(label)).toBeVisible()
  await expect(page.getByText(new RegExp(P.profile.firstOpening.split('{')[0].trim()))).toBeVisible()
  await page.getByRole('link', { name: P.profile.book }).click()
  await expect(page).toHaveURL(new RegExp(`/rdv/${siteId}$`))
  await chooseATimeNextWeek(page, label)

  const family = unusedName('Essai')
  await page.getByLabel(new RegExp(`^${P.phone}`)).fill('+225 00 00 00 00 01')
  await page.getByLabel(new RegExp(`^${P.family}`)).fill(family)
  await page.getByLabel(new RegExp(`^${P.given}`)).fill('Navigateur')
  // Birth date under "more"; giving it online skips the desk's completion dialog.
  await page.getByText(P.more).click()
  await page.getByLabel(new RegExp(`^${P.birthDate}`)).fill('1990-05-12')
  await page.getByRole('button', { name: P.continue }).click()
  await page.getByRole('button', { name: P.confirm }).click()
  await expect(page.getByRole('heading', { name: P.doneTitle })).toBeVisible()
  await expect(page.getByText(/^[A-Z2-9]{8}$/)).toBeVisible()

  await page.getByRole('link', { name: P.manage.open }).click()
  await expect(page.getByRole('heading', { name: P.manage.status.booked })).toBeVisible()
  await expect(page.getByRole('button', { name: P.manage.move })).toBeVisible()

  const waiting = await request.get(`${appBase}/api/v1/facility/online-bookings`, {
    headers: desk.headers,
  })
  expect(waiting.status()).toBe(200)
  const bookings = ((await waiting.json()) as { bookings: StaffBooking[] }).bookings
  const booked = bookings.find((b) => b.identity.family === family && b.identity.given === 'Navigateur')
  expect(booked).toBeTruthy()
  const code = booked!.confirmationCode

  await page.setViewportSize({ width: 1280, height: 800 })
  await openDemoFacility(page)
  await openWorkspaceNav(page, fr.nav.agenda)
  // Enrolled + person session live, or the pending list is unreadable.
  await expect(page.getByText(fr.syncStatus.notEnrolled)).toHaveCount(0, { timeout: 60_000 })
  await expect(page.getByText(fr.booking.pendingUnreadable)).toHaveCount(0, { timeout: 60_000 })
  const codeField = page.getByRole('textbox', { name: fr.booking.codeLabel })
  await expect(codeField).toBeVisible()
  await codeField.fill(code)
  await codeField.press('Enter')
  const dialog = page.getByRole('dialog', { name: fr.booking.attachDialogTitle })
  await expect(dialog).toBeVisible({ timeout: 60_000 })
  await dialog.getByRole('button', { name: fr.booking.attachCreate }).click()
  await expect(dialog).toHaveCount(0, { timeout: 60_000 })
  await expect(page.getByText(fr.booking.attachFailed)).toHaveCount(0)
  // Re-enter code: agenda jumps to the booking's day (next week).
  await codeField.fill(code)
  await codeField.press('Enter')
  await expect(page.getByText(fr.booking.codeAttached)).toBeVisible({ timeout: 30_000 })
  // Display order is family then given (formatPatientName).
  await expect(page.getByRole('button', { name: `${family} Navigateur` })).toBeVisible()
  await logoutFromWorkspace(page)
})

test('a parent keeps their child in their account, books for them, and finds the visit under their name', async ({
  page,
  request,
}) => {
  test.skip(process.env.E2E_REQUIRE_API !== '1', 'books against a real sync-api only')
  const appBase = process.env.E2E_BASE_URL ?? 'http://demo.kenelafia.localhost'
  const siteId = demoEnv('DEMO_FACILITY_ID')
  const { label } = await openAgendaOnline(request, appBase, siteId)

  const login = `parent-${randomUUID().slice(0, 8)}`
  const password = `Parent-${randomUUID()}`
  const registered = await request.post(`${appBase}/api/v1/ecosystem/register`, {
    data: { login, password, displayName: 'Parent E2E' },
  })
  expect(registered.ok(), await registered.text()).toBe(true)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/pro/compte')
  await page.getByLabel(fr.ecosystem.login).fill(login)
  // Field name also reads its required mark; the eye button's starts otherwise.
  await page.getByRole('textbox', { name: new RegExp(`^${fr.ecosystem.password}`) }).fill(password)
  await page.getByRole('button', { name: fr.ecosystem.submitLogin }).click()
  await expect(page.getByRole('heading', { name: fr.ecosystem.appointmentsTitle })).toBeVisible()
  await page.getByRole('button', { name: fr.ecosystem.profileAdd }).click()
  const family = unusedName('Enfant')
  await page.getByLabel(new RegExp(`^${fr.ecosystem.profileFamily}`)).fill(family)
  await page.getByLabel(new RegExp(`^${fr.ecosystem.profileGiven}`)).fill('Fanta')
  await page.getByLabel(new RegExp(`^${fr.ecosystem.profileBirthDate}`)).fill('2021-03-14')
  await page.getByRole('button', { name: fr.ecosystem.profileSave }).click()
  await expect(page.getByText(`Fanta ${family}`)).toBeVisible()

  await page.goto(`/rdv/${siteId}`)
  await chooseATimeNextWeek(page, label)
  await page.getByRole('radio', { name: new RegExp(`^Fanta ${family}`) }).click()
  const patient = page.getByRole('group', { name: P.patientTitle })
  await expect(patient.getByLabel(new RegExp(`^${P.birthDate}`))).toHaveValue('2021-03-14')
  // Parent saved no own details: they type theirs as the booker.
  const booker = page.getByRole('group', { name: P.bookerTitle })
  await booker.getByLabel(new RegExp(`^${P.family}`)).fill(family)
  await booker.getByLabel(new RegExp(`^${P.given}`)).fill('Awa')
  await booker.getByLabel(new RegExp(`^${P.bookerPhone}`)).fill('+225 00 00 00 00 02')
  await page.getByRole('button', { name: P.continue }).click()
  await page.getByRole('button', { name: P.confirm }).click()
  await expect(page.getByRole('heading', { name: P.doneTitle })).toBeVisible()

  await page.goto('/pro/compte')
  await expect(
    page.getByText(fr.ecosystem.appointmentFor.replace('{name}', `Fanta ${family}`)),
  ).toBeVisible()
})
