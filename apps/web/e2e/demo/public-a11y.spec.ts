/**
 * WCAG 2.2 A/AA (axe) on the public patient doors in light and dark.
 */
import type { Page } from '@playwright/test'
import { patientFr } from '@kenelafia/i18n/patient/fr'
import { test, expect } from '../fixtures'
import { formatAxeViolations, runAxe, type AxeViolation } from '../a11y'

const DOORS: { path: string; heading: string }[] = [
  { path: '/', heading: patientFr.home.headline },
  { path: '/annuaire', heading: patientFr.directory.title },
  { path: '/professionnels', heading: patientFr.pro.headline },
  { path: '/legal/mentions', heading: patientFr.legal.mentions.title },
]

function findings(where: string, violations: AxeViolation[]): string[] {
  return violations.map((v) => `${where}: ${formatAxeViolations([v])}`)
}

async function openDoor(page: Page, path: string, heading: string) {
  await page.goto(path)
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible({
    timeout: 60_000,
  })
}

test.describe('public a11y', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test(`public doors, ${scheme}`, async ({ page }) => {
      // reducedMotion also hides the hero glow so axe samples the solid fill behind copy.
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      const report: string[] = []
      for (const door of DOORS) {
        await openDoor(page, door.path, door.heading)
        report.push(...findings(door.path, await runAxe(page)))
      }
      expect(report, report.join('\n')).toEqual([])
    })
  }
})
