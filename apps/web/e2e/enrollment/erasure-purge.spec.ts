import type { Page } from '@playwright/test'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import { dismissInstallBanner, openFirstEnrollment, enrollFacility } from '../helpers'

/**
 * Subject-rights erasure door. Honouring an erasure needs the central server (purge + ledger).
 * Offline enrollment asserts the panel is reachable for an admin with `patient:delete` and that
 * the UI refuses to pretend an offline workstation can erase — `serverRequired`, not a fake success.
 */

const PASSWORD = 'SecurePass2024!'

async function enrollPractice(page: Page): Promise<void> {
  await dismissInstallBanner(page)
  await openFirstEnrollment(page)
  await enrollFacility(page, {
    siteName: 'Cabinet Effacement',
    codePrefix: 'EFF',
    adminName: 'Dr Efface',
    password: PASSWORD,
  })
}

test('Demandes de dossier is reachable and refuses erasure without the central server', async ({
  page,
}) => {
  await enrollPractice(page)

  await page.getByRole('button', { name: fr.nav.settings }).click()
  await page.getByRole('button', { name: fr.settings.pages.data.title }).click()

  await expect(page.getByText(fr.security.rightsTitle)).toBeVisible()
  await expect(page.getByText(fr.security.serverRequired)).toBeVisible()
  // No register/honour controls while offline — a silent empty form would be worse.
  await expect(page.getByRole('button', { name: /Enregistrer la demande|Honorer/ })).toHaveCount(0)

  await page.screenshot({ path: 'e2e/screenshots/erasure-purge.png', fullPage: true })
})
