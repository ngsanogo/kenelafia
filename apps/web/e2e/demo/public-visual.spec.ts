/**
 * Visual baselines for public patient doors (light/dark). Same E2E_VISUAL gate as clinical visual.
 */
import { patientFr } from '@kenelafia/i18n/patient/fr'
import { expect } from '../fixtures'
import { visualRegression } from '../visual'

visualRegression('public doors', { maxDiffPixelRatio: 0.02 }, async ({ page, snap }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: patientFr.home.headline })).toBeVisible()
  await snap('public-home')

  await page.goto('/annuaire')
  await expect(page.getByRole('heading', { level: 1, name: patientFr.directory.title })).toBeVisible()
  await snap('public-directory')

  await page.goto('/professionnels')
  await expect(page.getByRole('heading', { name: patientFr.pro.headline })).toBeVisible()
  await snap('public-professionals')

  await page.goto('/legal/mentions')
  await expect(
    page.getByRole('heading', { level: 1, name: patientFr.legal.mentions.title }),
  ).toBeVisible()
  await snap('public-legal')
})
