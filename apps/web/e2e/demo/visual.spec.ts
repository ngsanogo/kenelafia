/**
 * Visual baselines for key screens (light/dark). Run only under the pinned Playwright image
 * (`E2E_VISUAL=1`); host browsers are skipped. Clock pinned so demo "today" renders the same day.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures'
import { dismissInstallBanner, openDemoFacility, openWorkspaceNav } from '../helpers'
import { fr } from '@kenelafia/i18n/fr'

const VISUAL = process.env.E2E_VISUAL === '1'
/** Tuesday morning; demo books open appointments from two days after "today". */
const PINNED_NOW = new Date('2026-10-13T10:42:00')
/** Week-strip day name: short caption then long day (WCAG 2.5.3). */
const BOOKED_DAY = /jeudi 15 octobre 2026/

async function go(page: Page, name: string) {
  await openWorkspaceNav(page, name)
  await page.waitForLoadState('networkidle')
}

async function snap(page: Page, name: string, maxDiffPixelRatio = 0.01) {
  await expect(page).toHaveScreenshot(`${name}.png`, {
    animations: 'disabled',
    caret: 'hide',
    // Sub-pixel antialiasing differs across CPU arches; patient last-visit hydrates late — allow more.
    maxDiffPixelRatio,
  })
}

test.describe('visual regression', () => {
  test.skip(!VISUAL, 'baselines are rendered in the Playwright image: pnpm e2e:visual')
  test.use({ viewport: { width: 1280, height: 800 } })

  for (const scheme of ['light', 'dark'] as const) {
    test(`key screens, ${scheme}`, async ({ page }) => {
      await page.clock.setFixedTime(PINNED_NOW)
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await dismissInstallBanner(page)
      await page.goto('/pro/')
      await expect(page.getByLabel(fr.login.username)).toBeVisible({ timeout: 300_000 })
      await snap(page, `login-${scheme}`)

      await openDemoFacility(page)
      await go(page, fr.nav.agenda)
      await page.getByRole('button', { name: BOOKED_DAY }).click()
      await expect(page.getByRole('table', { name: fr.agenda.register })).toBeVisible()
      await snap(page, `agenda-day-${scheme}`)

      await page.getByRole('button', { name: fr.agenda.viewWeek, exact: true }).click()
      await snap(page, `agenda-week-${scheme}`)

      await go(page, fr.nav.patients)
      // Wait for a real row + settled last-visit cell, not merely "not empty" (hydration drift).
      await expect(page.getByText(fr.patient.empty)).toBeHidden({ timeout: 240_000 })
      await expect(page.getByRole('status', { name: fr.common.loading })).toHaveCount(0)
      const firstDataRow = page.getByRole('row').nth(1)
      await expect(firstDataRow).toBeVisible()
      await expect(firstDataRow).toContainText(/\d{1,2}\s+\w{3,4}\.?|\d{4}/)
      // Search autofocus paints a caret/ring that antialiases differently run to run.
      await page.getByLabel(fr.common.search).blur()
      await snap(page, `patients-${scheme}`, 0.03)
    })
  }
})
