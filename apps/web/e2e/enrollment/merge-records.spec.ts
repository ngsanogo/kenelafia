import type { Page } from '@playwright/test'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import { dismissInstallBanner, openFirstEnrollment, enrollFacility } from '../helpers'

/**
 * Two records opened for one person, the allergy written on the form of only one of them. After the
 * merge the record that stays must say it: nobody opens the absorbed one any more.
 */

const FAMILY = 'FusionE2e'
const ALLERGY = 'Pénicilline (choc)'

/** Opens a record from the register, and leaves its chart on screen. */
async function createRecord(page: Page, given: string, phone: string, allergy?: string): Promise<void> {
  await page.getByRole('button', { name: fr.patient.new }).click()
  await page.getByRole('textbox', { name: /^Nom/ }).fill(FAMILY)
  await page.getByRole('textbox', { name: /^Prénom/ }).fill(given)
  await page.locator('input[type="date"]').fill('1990-03-15')
  await page.getByRole('textbox', { name: fr.patient.phone, exact: true }).fill(phone)
  if (allergy) {
    await page.getByRole('button', { name: fr.patient.sectionAdmin }).click()
    await page.getByRole('textbox', { name: fr.patient.allergies }).fill(allergy)
  }
  await page.getByRole('button', { name: fr.common.save, exact: true }).click()
}

test('the record that stays says the allergy written on the form of the one it absorbs', async ({
  page,
}) => {
  await dismissInstallBanner(page)
  await openFirstEnrollment(page)
  await enrollFacility(page, {
    siteName: 'Cabinet Fusion',
    codePrefix: 'FUS',
    adminName: 'Dr Fusion',
    password: 'SecurePass2024!',
  })
  await page.getByRole('button', { name: fr.nav.patients, exact: true }).click()
  await createRecord(page, 'Awa', '76001122', ALLERGY)
  await page.getByRole('button', { name: fr.patient.listTitle }).click()
  await createRecord(page, 'Awa', '66001122')
  await page.getByRole('button', { name: fr.patient.dupCreateAnyway }).click()

  const identity = page.getByRole('region', { name: fr.patient.identityBand })
  await expect(identity).toBeVisible()
  await expect(identity.getByText(ALLERGY)).toHaveCount(0)

  await page.getByRole('tab', { name: fr.patient.tabIdentity }).click()
  await page.getByRole('button', { name: fr.patient.mergeInto }).click()
  const question = page.getByRole('dialog', { name: fr.patient.mergeConfirmTitle })
  await expect(question).toContainText(fr.patient.mergeDisagreement)
  await question.getByRole('button', { name: fr.patient.mergeConfirmAction }).click()

  await expect(identity.getByText(ALLERGY)).toBeVisible()
  await page.screenshot({ path: 'e2e/screenshots/merge-records.png', fullPage: true })
})
