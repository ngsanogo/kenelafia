/**
 * WCAG 2.2 A/AA (axe, colour contrast) on facility screens in light and dark; any violation fails.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures'
import { dismissInstallBanner, openDemoFacility, openWorkspaceNav } from '../helpers'
import { formatAxeViolations, runAxe, type AxeViolation } from '../a11y'
import { fr } from '@kenelafia/i18n/fr'

const MODULES: (string | RegExp)[] = [
  // Accueil may carry the follow-up count in its accessible name (`…, N relance(s) à traiter`).
  new RegExp(`^${fr.nav.dashboard}`),
  fr.nav.agenda,
  fr.nav.patients,
  fr.nav.prescription,
  fr.nav.reports,
  // Cash-queue count is part of the accessible name.
  new RegExp(`^${fr.nav.billing}`),
  fr.nav.imaging,
  fr.nav.pharmacy,
  fr.nav.research,
  fr.nav.settings,
  // Profile link ends with "Mon profil" after the person's name.
  new RegExp(`${fr.nav.account}$`),
]

async function open(page: Page, name: string | RegExp) {
  await openWorkspaceNav(page, name)
  await page.waitForLoadState('networkidle')
  // A failed lazy chunk shows the module-load well with no h1 — fail on that text instead of
  // waiting the expect timeout for a heading that will never arrive.
  const heading = page.getByRole('heading', { level: 1 }).first()
  const moduleFailed = page.getByText(fr.errors.moduleLoadTitle)
  await Promise.race([
    heading.waitFor({ state: 'visible', timeout: 60_000 }),
    moduleFailed.waitFor({ state: 'visible', timeout: 60_000 }).then(async () => {
      throw new Error(`module failed to load while opening ${String(name)}`)
    }),
  ])
  await expect(heading).toBeVisible()
}

function findings(where: string, violations: AxeViolation[]): string[] {
  return violations.map((v) => `${where}: ${formatAxeViolations([v])}`)
}

test.describe('a11y', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test(`sign-in, account door, and platform login, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await dismissInstallBanner(page)
      await page.goto('/pro/')
      await expect(page.getByLabel(fr.login.username)).toBeVisible({ timeout: 300_000 })
      const report = findings('login', await runAxe(page))
      await page.goto('/pro/compte')
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
      report.push(...findings('/pro/compte', await runAxe(page)))
      await page.goto('/pro/platform')
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 60_000 })
      report.push(...findings('/pro/platform', await runAxe(page)))
      expect(report, report.join('\n')).toEqual([])
    })

    test(`every module screen and a patient chart, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await openDemoFacility(page)
      const report: string[] = []
      for (const name of MODULES) {
        await open(page, name)
        report.push(...findings(String(name), await runAxe(page)))
      }
      await open(page, fr.nav.patients)
      await expect(page.getByText(fr.patient.empty)).toBeHidden({ timeout: 240_000 })
      await page
        .getByRole('link', { name: /Diarra/ })
        .or(page.getByRole('button', { name: /Diarra/ }))
        .first()
        .click()
      await expect(page.getByRole('heading', { level: 1, name: /Diarra/ })).toBeVisible()
      report.push(...findings('patient chart', await runAxe(page)))
      expect(report, report.join('\n')).toEqual([])
    })
  }
})
