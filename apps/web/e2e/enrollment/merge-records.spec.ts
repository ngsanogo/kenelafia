import type { Page } from '@playwright/test'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import { dismissInstallBanner, openFirstEnrollment, enrollFacility } from '../helpers'

/**
 * Two records opened for one person, the allergy and the person to call written on the form of only
 * one of them. After the merge the record that stays must say them: nobody opens the absorbed one any
 * more.
 */

const FAMILY = 'FusionE2e'
const ALLERGY = 'Pénicilline (choc)'
const CONTACT = 'Issa FusionE2e'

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
    await page.getByRole('textbox', { name: fr.patient.emergencyContact, exact: true }).fill(CONTACT)
  }
  await page.getByRole('button', { name: fr.common.save, exact: true }).click()
}

async function openRegister(page: Page): Promise<void> {
  await dismissInstallBanner(page)
  await openFirstEnrollment(page)
  await enrollFacility(page, {
    siteName: 'Cabinet Fusion',
    codePrefix: 'FUS',
    adminName: 'Dr Fusion',
    password: 'SecurePass2024!',
  })
  await page.getByRole('button', { name: fr.nav.patients, exact: true }).click()
}

/** From the chart on screen, absorbs the other record opened for the same person. */
async function mergeIntoThisRecord(page: Page): Promise<void> {
  await page.getByRole('tab', { name: fr.patient.tabIdentity }).click()
  await page.getByRole('button', { name: fr.patient.mergeInto }).click()
  const question = page.getByRole('dialog', { name: fr.patient.mergeConfirmTitle })
  await expect(question).toContainText(fr.patient.mergeDisagreement)
  await question.getByRole('button', { name: fr.patient.mergeConfirmAction }).click()
  await expect(question).toBeHidden()
}

test('the record that stays says the allergy and the contact written on the form of the one it absorbs', async ({
  page,
}) => {
  await openRegister(page)
  await createRecord(page, 'Awa', '76001122', ALLERGY)
  await page.getByRole('button', { name: fr.patient.listTitle }).click()
  await createRecord(page, 'Awa', '66001122')
  await page.getByRole('button', { name: fr.patient.dupCreateAnyway }).click()

  const identity = page.getByRole('region', { name: fr.patient.identityBand })
  await expect(identity).toBeVisible()
  await expect(identity.getByText(ALLERGY)).toHaveCount(0)

  await mergeIntoThisRecord(page)

  await expect(identity.getByText(ALLERGY)).toBeVisible()
  await expect(page.getByText(CONTACT)).toBeVisible()
  await page.screenshot({ path: 'e2e/screenshots/merge-records.png', fullPage: true })
})

test('a prescription written before the merge names the record that stays, and is revised for it', async ({
  page,
}) => {
  await openRegister(page)
  await createRecord(page, 'Awa', '76001122')
  await page.getByRole('button', { name: fr.nav.prescription, exact: true }).click()
  await page.getByRole('button', { name: fr.prescription.newRx }).click()
  await page.getByPlaceholder(fr.prescription.searchPatient).fill(FAMILY)
  await page
    .getByRole('button', { name: new RegExp(FAMILY) })
    .first()
    .click()
  await page.getByPlaceholder(/Rechercher un médicament/).fill('paracétamol')
  await page
    .getByRole('button', { name: /Paracétamol comprimé 500 mg/ })
    .first()
    .click()
  await page.getByRole('textbox', { name: fr.prescription.dosage }).fill('1 comprimé x3')
  const issue = page.getByRole('button', { name: fr.prescription.issue })
  await expect(issue).toBeEnabled({ timeout: 30_000 })
  await issue.click()

  await page.getByRole('button', { name: fr.nav.patients, exact: true }).click()
  await createRecord(page, 'Awa', '66001122', ALLERGY)
  await page.getByRole('button', { name: fr.patient.dupCreateAnyway }).click()
  await mergeIntoThisRecord(page)

  await page.getByRole('button', { name: fr.nav.prescription, exact: true }).click()
  await expect(page.getByText(`${FAMILY} Awa`).first()).toBeVisible()
  await page.screenshot({ path: 'e2e/screenshots/merge-records-board.png' })
  await page.getByRole('button', { name: fr.prescription.revise }).click()
  await page.getByRole('dialog').getByRole('button', { name: fr.common.confirm }).click()
  await expect(page.getByRole('heading', { name: fr.prescription.reviseTitle })).toBeVisible()
  await expect(page.getByText(ALLERGY).first()).toBeVisible()
  await page.screenshot({ path: 'e2e/screenshots/merge-records-revision.png' })
})
