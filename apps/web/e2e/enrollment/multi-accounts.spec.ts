import type { Page } from '@playwright/test'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import {
  dismissInstallBanner,
  openFirstEnrollment,
  logoutFromWorkspace,
  enrollFacility,
} from '../helpers'

/**
 * Admin adds a staff account; that account signs in with its own credentials. Enrollment bundle.
 */

const ADMIN_PASSWORD = 'SecurePass2024!'
const NEW_PASSWORD = 'OtherPass2024!'

async function enrollAdministrator(page: Page): Promise<void> {
  await dismissInstallBanner(page)
  await openFirstEnrollment(page)
  await enrollFacility(page, {
    siteName: 'CSCOM Multi-comptes',
    codePrefix: 'CMC',
    adminName: 'Dr Chef',
    password: ADMIN_PASSWORD,
  })
}

test('the administrator adds a staff account, which logs in with its own credentials', async ({
  page,
}) => {
  await enrollAdministrator(page)

  await page.getByRole('button', { name: fr.nav.settings }).click()
  // Staff accounts are on Settings' team page.
  await page.getByRole('button', { name: fr.settings.pages.team.title }).click()
  await expect(page.getByRole('heading', { name: fr.settings.usersTitle })).toBeVisible()
  await page.getByRole('button', { name: 'Ajouter un compte' }).click()

  await page.getByLabel(fr.settings.usersName).fill('Awa Koné')
  const newUsernameField = page.getByLabel('Identifiant de connexion')
  await expect(newUsernameField).not.toHaveValue('')
  const newUsername = await newUsernameField.inputValue()
  await page.getByLabel('Mot de passe du compte', { exact: true }).fill(NEW_PASSWORD)
  await page.getByLabel('Confirmer le mot de passe', { exact: true }).fill(NEW_PASSWORD)
  await page.getByLabel('Votre mot de passe (confirmation)').fill(ADMIN_PASSWORD)
  await page.getByRole('button', { name: 'Créer le compte' }).click()

  await expect(page.getByText('Compte « Awa Koné » créé.')).toBeVisible()
  await page.screenshot({ path: 'e2e/screenshots/multi-comptes.png', fullPage: true })

  await logoutFromWorkspace(page)
  await expect(page.getByRole('heading', { name: 'CSCOM Multi-comptes' })).toBeVisible()
  await expect(page.getByLabel('Identifiant')).toBeVisible()

  await page.getByLabel('Identifiant').fill(newUsername)
  await page.getByLabel('Mot de passe', { exact: true }).fill(NEW_PASSWORD)
  await page.getByRole('button', { name: 'Se connecter' }).click()
  await expect(page.getByRole('button', { name: 'Patients', exact: true })).toBeVisible()
})
