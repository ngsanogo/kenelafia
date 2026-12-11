import type { Page } from '@playwright/test'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import { dismissInstallBanner, openFirstEnrollment, enrollFacility } from '../helpers'

/**
 * §7 prescription safety-override: a blocking finding holds "issue" until a reason is written.
 * Exercises the OVERRIDE MECHANISM, not clinical correctness of any threshold. Trigger is a draft,
 * clinically-UNVALIDATED rule — acetylsalicylic acid contraindicated before 16 (posologyCatalog.ts,
 * §7). Assertions are about barrier + override flow only. Needs enrollment bundle with
 * VITE_ALLOW_DRAFT_CONTENT=true.
 */

const PASSWORD = 'SecurePass2024!'
const PATIENT_FAMILY = 'RxE2e'
const PATIENT_GIVEN = 'Fatou'
const OVERRIDE_REASON = 'Benefit outweighs risk, prescriber informed (synthetic e2e)'

async function enrollPractice(page: Page): Promise<void> {
  await dismissInstallBanner(page)
  await openFirstEnrollment(page)
  await enrollFacility(page, {
    siteName: 'Cabinet Rx',
    codePrefix: 'PHR',
    adminName: 'Dr Test',
    password: PASSWORD,
  })
}

/**
 * Synthetic minor (born 2015 ⇒ under 16). Age is the only input the ASA rule needs; posology can be anything.
 */
async function createOneMinor(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Patients', exact: true }).click()
  await page.getByRole('button', { name: 'Nouveau patient' }).click()
  await expect(page.getByRole('heading', { name: 'Nouveau patient' })).toBeVisible()
  await page.getByRole('textbox', { name: /^Nom/ }).fill(PATIENT_FAMILY)
  await page.getByRole('textbox', { name: /^Prénom/ }).fill(PATIENT_GIVEN)
  await page.locator('input[type="date"]').fill('2015-05-12')
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click()
  await expect(page.getByText(`${PATIENT_FAMILY} ${PATIENT_GIVEN}`).first()).toBeVisible()
}

test('a blocking safety finding holds the prescription until a reason to override it is written', async ({
  page,
}) => {
  await enrollPractice(page)
  await createOneMinor(page)

  await page.getByRole('button', { name: fr.nav.prescription, exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Prescription — ordonnances' })).toBeVisible()

  await page.getByRole('button', { name: 'Nouvelle ordonnance' }).click()

  await page.getByPlaceholder('Rechercher un patient…').fill(PATIENT_FAMILY)
  await page
    .getByRole('button', { name: new RegExp(PATIENT_FAMILY) })
    .first()
    .click()
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(PATIENT_FAMILY) })).toBeVisible()

  // ASA-500 from catalog; posology so the line counts as complete.
  await page.getByPlaceholder(/Rechercher un médicament/).fill('salicylique')
  await page
    .getByRole('button', { name: /Acide acétylsalicylique/ })
    .first()
    .click()
  await page.getByLabel('Posologie', { exact: true }).fill('1 comprimé')

  await expect(page.getByText(/contre-indiqué avant 16 ans/)).toBeVisible()
  const overrideBox = page.getByLabel('Motif de passage outre (obligatoire)')
  await expect(overrideBox).toBeVisible()

  const issueButton = page.getByRole('button', { name: /Émettre l.ordonnance/ })
  await expect(issueButton).toBeDisabled()

  await overrideBox.fill(OVERRIDE_REASON)
  await expect(issueButton).toBeEnabled()
  await issueButton.click()

  await expect(page.getByText(/Ordonnance émise pour/)).toBeVisible()
  await expect(page.getByText(new RegExp(`${PATIENT_FAMILY}`)).first()).toBeVisible()
  await page.screenshot({ path: 'e2e/screenshots/prescription-override.png', fullPage: true })
})
