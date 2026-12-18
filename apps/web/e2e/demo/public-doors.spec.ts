import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { fmt } from '@kenelafia/i18n'
import { fr } from '@kenelafia/i18n/fr'
import { patientFr } from '@kenelafia/i18n/patient/fr'
import { test, expect } from '../fixtures'
import { dismissInstallBanner } from '../helpers'

/** A value of the env file the stack starts with: the demo's secrets are public by construction. */
function demoEnv(name: string): string {
  const env = readFileSync(new URL('../../../../.env.demo', import.meta.url), 'utf8')
  const found = new RegExp(`^${name}=(.+)$`, 'm').exec(env)?.[1]?.trim()
  if (!found) throw new Error(`.env.demo sets no ${name}`)
  return found
}

/**
 * The public doors — `/` (patient home), `/patient`, `/rdv/<siteId>`,
 * `/cabinet/<siteId>`, `/annuaire`, `/pro/platform` — open on their own, before any facility
 * sign-in, as a fresh visitor sees them, and under the production Content-Security-Policy (the
 * fixture fails a spec on any violation).
 *
 * `App.tsx` routes the account and the console above the clinical shell under `/pro/`; the patient
 * pages are a page of their own (`patient.html`). What these specs assert is the door, not
 * the journey behind it: signing into an account and the console's site actions need a server and
 * are covered by the component suites (`src/ecosystem/AccountScreen.test.tsx`,
 * `src/ui/screens/PlatformConsoleScreen.test.tsx`); the booking journey is `patient-booking.spec.ts`.
 * The booking door is the one that talks to the server on load, so its message depends on whether a
 * sync-api answers behind `E2E_BASE_URL`.
 */

/** A well-formed site id no facility has: the server answers `site.not_found`. */
const UNKNOWN_SITE = '00000000-0000-4000-8000-000000000000'

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A text field by its label. Required fields append a screen-reader « Champ obligatoire ». */
function field(page: Page, label: string) {
  return page.getByRole('textbox', { name: new RegExp(`^${escape(label)}\\b`) })
}

test.beforeEach(async ({ page }) => {
  await dismissInstallBanner(page)
})

test('/ is the patient home with search and the two doors, never the clinical shell', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: patientFr.home.headline })).toBeVisible()
  await expect(page.getByRole('search')).toBeVisible()
  // exact: the empty-cities CTA is « Créer mon compte », which otherwise matches « Mon compte ».
  await expect(page.getByRole('link', { name: patientFr.home.patient, exact: true })).toHaveAttribute(
    'href',
    '/patient',
  )
  await expect(
    page.getByRole('link', { name: patientFr.home.professional, exact: true }),
  ).toHaveAttribute('href', '/professionnels')
  await expect(page.getByRole('button', { name: 'Patients', exact: true })).toHaveCount(0)
})

/**
 * The suite blocks service workers by default so a stale worker cannot poison other journeys.
 * This door needs a worker: after `/pro/` installs it, `/` must still be the patient home.
 */
test.describe('public home after the clinical service worker', () => {
  test.use({ serviceWorkers: 'allow' })

  test('/ stays the patient home after a visit to /pro/', async ({ page }) => {
    await page.goto('/pro/')
    await expect(
      page.getByLabel(fr.login.username).or(page.getByRole('heading', { name: fr.workspaces.title })),
    ).toBeVisible({ timeout: 300_000 })
    await page.waitForFunction(async () => {
      if (!navigator.serviceWorker) return false
      const ready = await navigator.serviceWorker.ready
      return Boolean(ready.active)
    })
    await page.reload()
    await expect(
      page.getByLabel(fr.login.username).or(page.getByRole('heading', { name: fr.workspaces.title })),
    ).toBeVisible({ timeout: 300_000 })

    await page.goto('/')
    expect(new URL(page.url()).pathname).toBe('/')
    await expect(page.getByRole('heading', { name: patientFr.home.headline })).toBeVisible()
    await expect(page.getByRole('search')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Patients', exact: true })).toHaveCount(0)
  })
})

test('/pro/ opens the facility door (clinical app)', async ({ page }) => {
  await page.goto('/pro/')
  await expect(
    page.getByLabel(fr.login.username).or(page.getByRole('heading', { name: fr.workspaces.title })),
  ).toBeVisible({
    timeout: 300_000,
  })
})

test('/patient opens the patient account sign-in, outside the clinical shell', async ({ page }) => {
  await page.goto('/patient')
  await expect(page).toHaveURL(/\/patient$/)
  await expect(page.getByRole('heading', { name: fr.ecosystem.title })).toBeVisible()
  await expect(field(page, fr.ecosystem.login)).toBeVisible()
  await expect(field(page, fr.ecosystem.password)).toBeVisible()
  await expect(page).toHaveTitle(new RegExp(`^${escape(fr.ecosystem.title)}`))
  // The clinical shell is not behind it: no patient list.
  await expect(page.getByRole('button', { name: 'Patients', exact: true })).toHaveCount(0)
})

test('/compte leads to /patient, and staff still find the account at /pro/compte', async ({ page }) => {
  await page.goto('/compte')
  await expect(page).toHaveURL(/\/patient$/)
  await expect(page.getByRole('heading', { name: fr.ecosystem.title })).toBeVisible()
  await page.goto('/pro/compte')
  await expect(page).toHaveURL(/\/pro\/compte\/?$/)
  await expect(page.getByRole('heading', { name: fr.ecosystem.title })).toBeVisible()
})

test('a legacy /pro/#/compte bookmark becomes /pro/compte', async ({ page }) => {
  await page.goto('/pro/#/compte')
  await expect(page).toHaveURL(/\/pro\/compte\/?$/)
  await expect(page.getByRole('heading', { name: fr.ecosystem.title })).toBeVisible()
})

test('/pro/platform opens the operator sign-in, outside the clinical shell', async ({ page }) => {
  await page.goto('/pro/platform')
  await expect(page.getByRole('heading', { name: fr.platform.login.title })).toBeVisible()
  await expect(field(page, fr.platform.login.username)).toBeVisible()
  await expect(field(page, fr.platform.login.password)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Patients', exact: true })).toHaveCount(0)
})

test('/rdv/<siteId> stands alone and says plainly when the practice cannot be reached', async ({
  page,
}) => {
  await page.goto(`/rdv/${UNKNOWN_SITE}`)
  await expect(page.getByText(patientFr.pageTitle).first()).toBeVisible()
  // With a server, an unknown practice is named as such; on a static preview nothing answers, and
  // the page says so — never an empty form, never the clinical app.
  const expected =
    process.env.E2E_REQUIRE_API === '1'
      ? [patientFr.errors.siteUnknown]
      : [patientFr.errors.siteUnknown, patientFr.errors.offline]
  await expect(page.getByText(new RegExp(expected.map(escape).join('|')))).toBeVisible()
  await expect(page.getByRole('button', { name: 'Patients', exact: true })).toHaveCount(0)
})

test('a booking link printed before the page had its own address still leads there', async ({
  page,
}) => {
  await page.goto(`/#/rdv/${UNKNOWN_SITE}`)
  await expect(page).toHaveURL(new RegExp(`/rdv/${UNKNOWN_SITE}$`))
  await expect(page.getByText(patientFr.pageTitle).first()).toBeVisible()
})

test('/cabinet/<siteId> and /annuaire are patient pages too, never the clinical app', async ({
  page,
}) => {
  await page.goto(`/cabinet/${UNKNOWN_SITE}`)
  const expected =
    process.env.E2E_REQUIRE_API === '1'
      ? [patientFr.errors.siteUnknown]
      : [patientFr.errors.siteUnknown, patientFr.errors.offline]
  await expect(page.getByText(new RegExp(expected.map(escape).join('|')))).toBeVisible()
  // One way back, to the directory; no "try again" for a facility that does not exist.
  await expect(
    page.getByRole('link', { name: new RegExp(escape(patientFr.backToDirectory)) }),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: patientFr.home.professional, exact: true }),
  ).toHaveAttribute('href', '/professionnels')

  await page.goto('/annuaire?ville=Nulle-part')
  // A city in the query becomes the page heading (`headingCity`); the bare title is the empty search.
  await expect(
    page.getByRole('heading', {
      name: fmt(patientFr.directory.headingCity, { city: 'Nulle-part' }),
    }),
  ).toBeVisible()
  await expect(page.getByRole('textbox', { name: patientFr.home.where })).toHaveValue('Nulle-part')
  // With a server, a city no facility names lists nothing; without one, the page says so.
  const answer =
    process.env.E2E_REQUIRE_API === '1'
      ? [patientFr.directory.none]
      : [patientFr.directory.none, patientFr.errors.offline]
  await expect(page.getByText(new RegExp(answer.map(escape).join('|')))).toBeVisible()
  await expect(page.getByRole('button', { name: 'Patients', exact: true })).toHaveCount(0)
})

test('Bamako home search finds the live demo cabinet with a bookable opening', async ({ page }) => {
  // The happy path the home chips advertise. Without a sync-api the directory cannot answer — skip,
  // not soft-pass.
  test.skip(process.env.E2E_REQUIRE_API !== '1', 'needs the demo directory API')
  const siteName = demoEnv('DEMO_FACILITY_NAME')
  await page.goto('/')
  await page.getByRole('button', { name: 'Bamako', exact: true }).click()
  await expect(page).toHaveURL(/\/annuaire\?ville=Bamako/)
  await expect(
    page.getByRole('heading', { name: fmt(patientFr.directory.headingCity, { city: 'Bamako' }) }),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: siteName, exact: true }).first()).toBeVisible()
  await expect(page.getByRole('link', { name: patientFr.profile.book }).first()).toBeVisible()
})

test('/patient leaves for the public home, not the facility login', async ({ page }) => {
  await page.goto('/patient')
  await expect(page.getByRole('heading', { name: fr.ecosystem.title })).toBeVisible()
  await page.getByRole('button', { name: fr.topBar.publicHome }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('heading', { name: patientFr.home.headline })).toBeVisible()
})

test('/legal serves the public legal pack on the patient bundle', async ({ page }) => {
  await page.goto('/legal')
  await expect(page.getByRole('heading', { name: patientFr.legal.index.title })).toBeVisible()
  // The same label also sits in the privacy footer — scope to the document list in the article.
  await expect(
    page.getByRole('article').getByRole('link', { name: patientFr.legal.links.cookies }),
  ).toHaveAttribute('href', '/legal/cookies')
  await page.goto('/legal/cookies')
  await expect(page.getByRole('heading', { name: patientFr.legal.cookies.title })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Patients', exact: true })).toHaveCount(0)
})

test('/professionnels is a patient page that leads a professional to sign in on /pro/', async ({
  page,
}) => {
  await page.goto('/professionnels')
  await expect(page.getByRole('heading', { name: patientFr.pro.headline })).toBeVisible()
  await expect(page.getByRole('heading', { name: patientFr.pro.plansTitle, exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: patientFr.pro.signIn })).toHaveAttribute('href', '/pro/')
  await expect(page.getByRole('button', { name: 'Patients', exact: true })).toHaveCount(0)
})

test('a refused field is brought into view below the band', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/professionnels')
  const send = page.getByRole('button', { name: patientFr.pro.submit })
  // Pressed with the first fields above, out of view.
  await send.evaluate((button) => button.scrollIntoView({ block: 'start' }))
  await send.press('Enter')
  const refused = page.locator('[aria-invalid="true"]')
  await expect(refused).toBeFocused()
  const band = await page.getByRole('banner').boundingBox()
  const label = await page.locator(`label[for="${await refused.getAttribute('id')}"]`).boundingBox()
  expect(label!.y).toBeGreaterThanOrEqual(band!.y + band!.height)
})

test('the manage page shares the public chrome', async ({ page }) => {
  // A well-formed token no appointment has: the page still paints the doors.
  await page.goto('/r/aaaaaaaaaaaaaaaaaaaaaa')
  await expect(page.getByRole('link', { name: patientFr.home.brandAria })).toHaveAttribute('href', '/')
  await expect(
    page.getByRole('link', { name: patientFr.home.professional, exact: true }),
  ).toHaveAttribute('href', '/professionnels')
  await expect(page.getByRole('link', { name: patientFr.home.patient, exact: true })).toHaveAttribute(
    'href',
    '/patient',
  )
})
