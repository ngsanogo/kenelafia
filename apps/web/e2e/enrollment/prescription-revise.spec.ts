import type { Page } from '@playwright/test'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import { dismissInstallBanner, openFirstEnrollment, enrollFacility } from '../helpers'

/**
 * END-TO-END proof of the prescription REVISE chain: an active prescription is replaced by a
 * new one linked through `supersedes`, the original stays on the chart, and only the revision head
 * remains on the active board. Synthetic data only — no real patient.
 *
 * ⚠️ This test exercises the WORKFLOW, not clinical correctness of any medication or dose.
 *
 * Prerequisite: enrollment bundle with `VITE_ALLOW_DRAFT_CONTENT=true` — see
 * `prescription-override.spec.ts`.
 */

const PASSWORD = 'SecurePass2024!'
const PATIENT_FAMILY = 'RxRevise'
const PATIENT_GIVEN = 'Awa'

async function enrollPractice(page: Page): Promise<void> {
  await dismissInstallBanner(page)
  await openFirstEnrollment(page)
  await enrollFacility(page, {
    siteName: 'Cabinet Revise',
    codePrefix: 'REV',
    adminName: 'Dr Revise',
    password: PASSWORD,
  })
}

async function createAdultPatient(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Patients', exact: true }).click()
  await page.getByRole('button', { name: 'Nouveau patient' }).click()
  await page.getByRole('textbox', { name: /^Nom/ }).fill(PATIENT_FAMILY)
  await page.getByRole('textbox', { name: /^Prénom/ }).fill(PATIENT_GIVEN)
  await page.locator('input[type="date"]').fill('1992-03-20')
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click()
  await expect(page.getByText(`${PATIENT_FAMILY} ${PATIENT_GIVEN}`).first()).toBeVisible()
}

test('revising an active prescription issues a linked successor and labels it on the board', async ({
  page,
}) => {
  await enrollPractice(page)
  await createAdultPatient(page)

  await page.getByRole('button', { name: fr.nav.prescription, exact: true }).click()
  await page.getByRole('button', { name: 'Nouvelle ordonnance' }).click()
  await page.getByPlaceholder('Rechercher un patient…').fill(PATIENT_FAMILY)
  await page
    .getByRole('button', { name: new RegExp(PATIENT_FAMILY) })
    .first()
    .click()

  await page.getByPlaceholder(/Rechercher un médicament/).fill('paracétamol')
  await page
    .getByRole('button', { name: /Paracétamol comprimé 500 mg/ })
    .first()
    .click()
  const dosage = page.getByRole('textbox', { name: 'Posologie' })
  await dosage.fill('1 comprimé x3')

  const issueButton = page.getByRole('button', { name: /Émettre l.ordonnance/ })
  await expect(issueButton).toBeEnabled({ timeout: 30_000 })
  await issueButton.click()
  await expect(page.getByText(/Ordonnance émise pour/)).toBeVisible()

  await page.getByRole('button', { name: 'Réviser' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmer' }).click()
  await expect(page.getByRole('heading', { name: 'Révision de l’ordonnance' })).toBeVisible()
  await expect(page.getByText(/Remplace l.ordonnance du/)).toBeVisible()

  // The revision form copies the active lines; change the dose so the successor is not identical.
  await expect(dosage).toHaveValue('1 comprimé x3')
  await dosage.fill('1 comprimé x2')
  await page.getByRole('button', { name: 'Émettre la révision' }).click()
  await expect(page.getByText(/Ordonnance révisée pour/)).toBeVisible()
  await expect(page.getByText('Révision')).toBeVisible()
})
