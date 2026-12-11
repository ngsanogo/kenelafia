import type { Page } from '@playwright/test'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import { dismissInstallBanner, openFirstEnrollment, enrollFacility } from '../helpers'

/**
 * After demo seed, home surfaces unpaid invoices (offline worklist). Needs enrollment bundle.
 */

const PASSWORD = 'SecurePass2024!'

async function enrollAndSeed(page: Page): Promise<void> {
  await dismissInstallBanner(page)
  await openFirstEnrollment(page)
  await enrollFacility(page, {
    siteName: 'CSCOM Relances',
    codePrefix: 'CRL',
    adminName: 'Dr Test',
    password: PASSWORD,
  })

  await page.getByRole('button', { name: fr.nav.settings }).click()
  // Demo bench lives on Settings' technical page.
  await page.getByRole('button', { name: fr.settings.pages.technical.title }).click()
  await page.getByRole('button', { name: 'Charger les patients de démonstration' }).click()
  await expect(page.getByText(/dossiers de démonstration ajoutés/)).toBeVisible()
}

test('the home screen surfaces reminders (unpaid invoices) after the demo', async ({ page }) => {
  await enrollAndSeed(page)

  // Anchor at start: follow-up count may follow the home link name.
  await page.getByRole('button', { name: new RegExp(`^${fr.nav.dashboard}`) }).click()

  await expect(page.getByRole('heading', { name: 'Relances & rappels' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Factures impayées' })).toBeVisible()
  await expect(page.getByText(/FCFA/).first()).toBeVisible()
  await page.screenshot({ path: 'e2e/screenshots/relances.png', fullPage: true })
})
