import { test, expect } from '../fixtures'
import { fr } from '@kenelafia/i18n/fr'
import { openDemoFacility, waitForDemoPatientList } from '../helpers'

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
