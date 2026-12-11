/**
 * Visual baselines for key screens (light/dark). Run only under the pinned Playwright image
 * (`E2E_VISUAL=1`); host browsers are skipped. Clock pinned so demo "today" renders the same day.
 */
import type { Page } from '@playwright/test'
import { expect } from '../fixtures'
import { openDemoFacility, openWorkspaceNav } from '../helpers'
import { visualRegression } from '../visual'
import { fr } from '@kenelafia/i18n/fr'

/** Tuesday morning; demo books open appointments from two days after "today". */
const PINNED_NOW = new Date('2026-10-13T10:42:00')
/** Week-strip day name: short caption then long day (WCAG 2.5.3). */
const BOOKED_DAY = /jeudi 15 octobre 2026/

async function go(page: Page, name: string) {
  await openWorkspaceNav(page, name)
  await page.waitForLoadState('networkidle')
}

visualRegression('key screens', { maxDiffPixelRatio: 0.01, now: PINNED_NOW }, async ({ page, snap }) => {
  await page.goto('/pro/')
  await expect(page.getByLabel(fr.login.username)).toBeVisible({ timeout: 300_000 })
  await snap('login')

  await openDemoFacility(page)
  await go(page, fr.nav.agenda)
  await page.getByRole('button', { name: BOOKED_DAY }).click()
  await expect(page.getByRole('table', { name: fr.agenda.register })).toBeVisible()
  await snap('agenda-day')

  await page.getByRole('button', { name: fr.agenda.viewWeek, exact: true }).click()
  await snap('agenda-week')

  await go(page, fr.nav.patients)
  // Wait for a real row + settled last-visit cell, not merely "not empty" (hydration drift).
  await expect(page.getByText(fr.patient.empty)).toBeHidden({ timeout: 240_000 })
  await expect(page.getByRole('status', { name: fr.common.loading })).toHaveCount(0)
  const firstDataRow = page.getByRole('row').nth(1)
  await expect(firstDataRow).toBeVisible()
  await expect(firstDataRow).toContainText(/\d{1,2}\s+\w{3,4}\.?|\d{4}/)
  // Search autofocus paints a caret/ring that antialiases differently run to run.
  await page.getByLabel(fr.common.search).blur()
  // The last-visit column hydrates late: allow more.
  await snap('patients', 0.03)
})
