import type { Page } from '@playwright/test'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import { dismissInstallBanner, openFirstEnrollment, enrollFacility } from '../helpers'

/**
 * Sync conflict review queue is reachable from Settings (technical). Offline enrollment cannot
 * invent a server LWW conflict; the oracle is the empty-queue copy that operators see before a
 * conflict arrives — the surface that must exist when one does.
 */

const PASSWORD = 'SecurePass2024!'

async function enrollPractice(page: Page): Promise<void> {
  await dismissInstallBanner(page)
  await openFirstEnrollment(page)
  await enrollFacility(page, {
    siteName: 'Cabinet Sync Review',
    codePrefix: 'SRQ',
    adminName: 'Dr Sync',
    password: PASSWORD,
  })
}

test('the sync review queue opens and shows the empty-state copy', async ({ page }) => {
  await enrollPractice(page)

  await page.getByRole('button', { name: fr.nav.settings }).click()
  await page.getByRole('button', { name: fr.settings.pages.technical.title }).click()

  await expect(page.getByRole('heading', { name: fr.sync.review })).toBeVisible()
  // Offline enrollment cannot reach the server queue — empty copy still renders after the failed fetch.
  await expect(page.getByText(fr.sync.reviewEmpty)).toBeVisible()
  await page.screenshot({ path: 'e2e/screenshots/sync-conflict-review.png', fullPage: true })
})
