/**
 * Visual baselines for billing + imaging (light/dark). Separate from key-screen baselines so
 * regenerating these does not rewrite login/agenda/patients snapshots.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures'
import { dismissInstallBanner, openDemoFacility, openWorkspaceNav } from '../helpers'
import { fr } from '@kenelafia/i18n/fr'

const VISUAL = process.env.E2E_VISUAL === '1'
const PINNED_NOW = new Date('2026-10-13T10:42:00')

async function snap(page: Page, name: string, maxDiffPixelRatio = 0.03) {
  await expect(page).toHaveScreenshot(`${name}.png`, {
    animations: 'disabled',
    caret: 'hide',
    maxDiffPixelRatio,
  })
}

test.describe('visual regression', () => {
  test.skip(!VISUAL, 'baselines are rendered in the Playwright image: pnpm e2e:visual')
  test.use({ viewport: { width: 1280, height: 800 } })

  for (const scheme of ['light', 'dark'] as const) {
    test(`billing and imaging, ${scheme}`, async ({ page }) => {
      await page.clock.setFixedTime(PINNED_NOW)
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await dismissInstallBanner(page)
      await openDemoFacility(page)

      // Cash-queue count is part of the accessible name (same as a11y-smoke).
      await openWorkspaceNav(page, new RegExp(`^${fr.nav.billing}`))
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
      await snap(page, `billing-${scheme}`)

      await openWorkspaceNav(page, fr.nav.imaging)
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
      await snap(page, `imaging-${scheme}`)
    })
  }
})
