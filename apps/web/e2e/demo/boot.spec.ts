import { BOOT_TEXT } from '@kenelafia/i18n/boot'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import { dismissInstallBanner } from '../helpers'

/**
 * Lost asset loads: clinical app reloads once then opens; patient page shows failure + retry,
 * never a white page. Cuts `main-*` / `patient-main-*` at the browser.
 */

test.beforeEach(async ({ page }) => {
  await dismissInstallBanner(page)
})

test('the clinical app whose code is lost once reloads by itself and opens', async ({ page }) => {
  let cut = 0
  await page.route(/\/assets\/main-[^/]+\.js$/, async (route) => {
    if (cut++ === 0) return route.abort('internetdisconnected')
    return route.continue()
  })

  await page.goto('/pro/compte')

  await expect(page.getByRole('heading', { name: fr.ecosystem.title })).toBeVisible()
  expect(cut, 'the code was asked for again after the cut').toBeGreaterThan(1)
})

test('the patient page whose code never arrives says so, and tries again on request', async ({
  page,
}) => {
  let asked = 0
  await page.route(/\/assets\/patient-main-[^/]+\.js$/, async (route) => {
    asked++
    return route.abort('internetdisconnected')
  })

  await page.goto('/annuaire')

  await expect(page.getByRole('alert')).toHaveText(BOOT_TEXT.fr.failed)
  // Alert means auto-reload stopped. Vite modulepreloads the chunk, so asks >1 — do not pin 2.
  expect(asked, 'the code was asked for again after the cut').toBeGreaterThan(1)
  await page.unroute(/\/assets\/patient-main-[^/]+\.js$/)
  await page.getByRole('button', { name: BOOT_TEXT.fr.retry }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
})
