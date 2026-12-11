import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import {
  expectWorkspaceReady,
  logoutFromWorkspace,
  openDemoFacility,
  openWorkspaceNav,
} from '../helpers'

test.describe.configure({ mode: 'serial' })

/**
 * Only an administrator may reverse a collection; a cashier never sees the control.
 * Component tests cover motif validation; this proves the role split reaches the browser.
 */

const DEMO_PASSWORD = 'DemoClinic2024!'

test('admin can reverse a paid invoice; cashier cannot (CAI-06)', async ({ page }) => {
  await openDemoFacility(page)

  await openWorkspaceNav(page, new RegExp(`^${fr.nav.billing}`))
  await expect(page.getByRole('button', { name: /Nouvelle facture/ })).toBeVisible()

  const paidInvoice = page
    .getByRole('heading', { name: 'Factures récentes' })
    .locator('..')
    .getByRole('button', { name: /Réglée/ })
    .first()
  await expect(paidInvoice).toBeVisible({ timeout: 60_000 })
  await paidInvoice.click()

  await expect(page.getByRole('button', { name: 'Contre-passer' })).toBeVisible()
  await page.getByRole('button', { name: 'Contre-passer' }).click()
  await page.getByLabel('Motif de la contre-passation').fill('Erreur de saisie e2e')
  // Icon (disabled) + danger confirm share the accessible name — confirm is last.
  await page.getByRole('button', { name: 'Contre-passer' }).last().click()
  await expect(page.getByRole('dialog', { name: /Confirmer/ })).toBeVisible()
  await page.getByRole('button', { name: 'Confirmer' }).click()
  await expect(page.getByText('Contre-passé')).toBeVisible()

  // Cashier: reverse control must be absent on a still-paid invoice (not the one just emptied).
  await logoutFromWorkspace(page)
  await page.getByLabel('Identifiant').fill('caissier')
  await page.getByLabel('Mot de passe', { exact: true }).fill(DEMO_PASSWORD)
  await page.getByRole('button', { name: 'Se connecter' }).click()
  await expectWorkspaceReady(page)

  await openWorkspaceNav(page, new RegExp(`^${fr.nav.billing}`))
  await page
    .getByRole('heading', { name: 'Factures récentes' })
    .locator('..')
    .getByRole('button', { name: /Réglée/ })
    .first()
    .click()
  await expect(page.getByRole('button', { name: 'Contre-passer' })).toHaveCount(0)
  // Positive control: till can still open the detail.
  await expect(page.getByRole('button', { name: /Retour|Imprimer le reçu/ }).first()).toBeVisible()
})
