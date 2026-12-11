import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures'
import {
  dismissInstallBanner,
  openFirstEnrollment,
  logoutFromWorkspace,
  enrollFacility,
} from '../helpers'

/**
 * Two facilities on one workstation coexist in the selector; opening A shows only A's login
 * (separate sealed databases). Needs enrollment bundle (`VITE_E2E_ENROLLMENT=true`).
 */

const PASSWORD = 'SecurePass2024!'
const SWITCH = 'Changer d’établissement' // typographic apostrophe — must match the i18n exactly

async function enroll(page: Page, siteName: string, prefix: string, userName: string): Promise<void> {
  await enrollFacility(page, {
    siteName: siteName,
    codePrefix: prefix,
    adminName: userName,
    password: PASSWORD,
  })
}

test('a single workstation hosts several partitioned establishments', async ({ page }) => {
  await dismissInstallBanner(page)
  await openFirstEnrollment(page)

  await enroll(page, 'Cabinet Alpha', 'CAB', 'Dr Alpha')

  await logoutFromWorkspace(page)
  await expect(page.getByRole('heading', { name: 'Cabinet Alpha' })).toBeVisible()
  await page.getByRole('button', { name: SWITCH }).click()
  await expect(page.getByRole('heading', { name: 'Choisir un établissement' })).toBeVisible()
  await expect(page.getByText('Cabinet Alpha')).toBeVisible()

  await page.getByRole('button', { name: 'Créer un établissement' }).click()
  await enroll(page, 'Hôpital Béta', 'HBE', 'Dr Béta')

  await logoutFromWorkspace(page)
  await expect(page.getByRole('heading', { name: 'Hôpital Béta' })).toBeVisible()
  await page.getByRole('button', { name: SWITCH }).click()
  await expect(page.getByRole('heading', { name: 'Choisir un établissement' })).toBeVisible()
  await expect(page.getByText('Cabinet Alpha')).toBeVisible()
  await expect(page.getByText('Hôpital Béta')).toBeVisible()
  await page.screenshot({ path: 'e2e/screenshots/multi-etablissement.png', fullPage: true })

  await page.getByText('Cabinet Alpha').click()
  await expect(page.getByRole('heading', { name: 'Cabinet Alpha' })).toBeVisible()
  await expect(page.getByLabel('Identifiant')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Hôpital Béta' })).toHaveCount(0)
})
