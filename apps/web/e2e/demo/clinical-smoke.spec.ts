import { test, expect } from '../fixtures'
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
