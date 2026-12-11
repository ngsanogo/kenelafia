import type { Page } from '@playwright/test'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import { dismissInstallBanner, openFirstEnrollment, enrollFacility } from '../helpers'

/**
 * Facility-wide MFA mandate surface. Local enroll and server provisioning both start with
 * `DEFAULT_SITE_SECURITY.mfaMandatory` on. Oracle: the toggle is checked after enroll, and an
 * administrator can turn the mandate off from Security settings.
 */

const PASSWORD = 'SecurePass2024!'

async function enrollPractice(page: Page): Promise<void> {
  await dismissInstallBanner(page)
  await openFirstEnrollment(page)
  await enrollFacility(page, {
    siteName: 'Cabinet MFA',
    codePrefix: 'MFA',
    adminName: 'Dr MFA',
    password: PASSWORD,
  })
}

test('local enroll starts with mfaMandatory on; an administrator can turn it off', async ({ page }) => {
  await enrollPractice(page)

  await page.getByRole('button', { name: fr.nav.settings }).click()
  await page.getByRole('button', { name: fr.settings.pages.team.title }).click()

  const toggle = page.getByRole('checkbox', { name: fr.security.mfaMandatoryToggle })
  await expect(toggle).toBeVisible()
  await expect(toggle).toBeChecked()

  await toggle.click()
  await expect(toggle).not.toBeChecked()

  await page.screenshot({ path: 'e2e/screenshots/mfa-mandatory.png', fullPage: true })
})
