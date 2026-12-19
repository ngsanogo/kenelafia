import { test, expect } from '../fixtures'
import { fr } from '@kenelafia/i18n/fr'
import { openDemoFacility, openWorkspaceNav, waitForDemoPatientList } from '../helpers'

test.describe.configure({ mode: 'serial' })

/**
 * Seeded patient → prescriptions surface on the record (demo bundle; not billing/calendar/sync).
 */

test('demo patient record opens the Ordonnances clinical surface', async ({ page }) => {
  await openDemoFacility(page)
  await waitForDemoPatientList(page)

  await page
    .getByText(/Konaté/)
    .first()
    .click()

  await expect(page.getByRole('heading', { name: /Konaté/ })).toBeVisible()

  await page.getByRole('tab', { name: 'Ordonnances' }).click()
  await expect(page.getByRole('heading', { name: 'Historique des ordonnances' })).toBeVisible()
})

test('the identity band sticks to the edge of the page, under the bar only where there is one', async ({
  page,
}) => {
  await openDemoFacility(page)
  await waitForDemoPatientList(page)
  await page
    .getByText(/Konaté/)
    .first()
    .click()
  const band = page.getByRole('region', { name: fr.patient.identityBand })
  await expect(band).toBeVisible()

  const topOnceScrolled = async () => {
    await page.mouse.wheel(0, 2000)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200)
    return Math.round((await band.boundingBox())!.y)
  }
  // Desk: the side column carries the navigation, so nothing sits above the band.
  await page.setViewportSize({ width: 1280, height: 800 })
  expect(await topOnceScrolled()).toBe(0)
  // Tablet: the 56 px bar does.
  await page.setViewportSize({ width: 820, height: 1000 })
  expect(await topOnceScrolled()).toBe(56)
})

test('on an 8-inch tablet held upright, the record keeps the name whole and its actions on screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 601, height: 962 })
  // A midwife has three buttons on the band: few enough to sit beside the name, and squeeze it.
  await openDemoFacility(page, 'sagefemme')
  await waitForDemoPatientList(page)
  await page
    .getByText(/Konaté/)
    .first()
    .click()
  const band = page.getByRole('region', { name: fr.patient.identityBand })
  const name = band.getByRole('heading', { name: /Konaté/ })
  await expect(name).toBeVisible()
  // One line of the band's heading is 28 px. Squeezed beside the buttons, the name took a word a line.
  expect((await name.boundingBox())!.height).toBeLessThan(40)
  const start = band.getByRole('button', { name: fr.encounter.start })
  expect((await start.boundingBox())!.y).toBeGreaterThan((await name.boundingBox())!.y)

  // A programme's actions stack in their cell rather than run past the screen's edge.
  const programs = page.getByRole('region', { name: fr.programs.title })
  await expect(programs.getByRole('button', { name: fr.encounter.new }).first()).toBeAttached()
  expect(await programs.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
})

test('at 1280 px the active prescriptions keep every action on screen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await openDemoFacility(page, 'medecin')
  await openWorkspaceNav(page, fr.nav.prescription)
  const region = page.getByRole('region', { name: fr.prescription.activeTitle, exact: true })
  const cancel = region.getByRole('button', { name: fr.prescription.cancel }).first()
  await expect(cancel).toBeVisible({ timeout: 240_000 })
  // The four labelled actions and the signature used to sit past the right edge: a clinician
  // had to scroll the table sideways to cancel a prescription.
  expect(await region.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  const box = await cancel.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(1280)
})
