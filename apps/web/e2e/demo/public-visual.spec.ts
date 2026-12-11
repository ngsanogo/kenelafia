/**
 * Visual baselines for public patient doors (light/dark). Same E2E_VISUAL gate as clinical visual.
 */
import type { Page } from '@playwright/test'
import { patientFr } from '@kenelafia/i18n/patient/fr'
import { test, expect } from '../fixtures'
import { useColorScheme } from '../helpers'

const VISUAL = process.env.E2E_VISUAL === '1'

async function snap(page: Page, name: string, maxDiffPixelRatio = 0.02) {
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
    test(`public doors, ${scheme}`, async ({ page }) => {
      await useColorScheme(page, scheme)

      await page.goto('/')
      await expect(page.getByRole('heading', { name: patientFr.home.headline })).toBeVisible()
      await snap(page, `public-home-${scheme}`)

      await page.goto('/annuaire')
      await expect(
        page.getByRole('heading', { level: 1, name: patientFr.directory.title }),
      ).toBeVisible()
      await snap(page, `public-directory-${scheme}`)

      await page.goto('/professionnels')
      await expect(page.getByRole('heading', { name: patientFr.pro.headline })).toBeVisible()
      await snap(page, `public-professionals-${scheme}`)

      await page.goto('/legal/mentions')
      await expect(
        page.getByRole('heading', { level: 1, name: patientFr.legal.mentions.title }),
      ).toBeVisible()
      await snap(page, `public-legal-${scheme}`)
    })
  }
})
