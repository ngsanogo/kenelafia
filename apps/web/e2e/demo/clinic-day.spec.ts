import type { Page } from '@playwright/test'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import { expectWorkspaceReady, logoutFromWorkspace, openDemoFacility } from '../helpers'

test.describe.configure({ mode: 'serial' })

/**
 * Desk → physician → till for one patient across roles. The clock is pinned at 10:05 so the demo
 * day's 14:30 patient is still ahead, and on yesterday: against a real server, today's clinic is
 * already there, seeded by another workstation at the real time of day, and in the evening nobody
 * in it is left to check in. Yesterday also never runs ahead of the server's clock.
 */

const PASSWORD = 'DemoClinic2024!'

async function signIn(page: Page, username: string): Promise<void> {
  await page.getByLabel(fr.login.username).fill(username)
  await page.getByLabel(fr.login.password, { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: fr.login.submit }).click()
  await expectWorkspaceReady(page)
}

function registerRow(page: Page, time: string) {
  return page
    .getByRole('region', { name: fr.dashboard.registerCaption })
    .getByRole('row')
    .filter({ hasText: time })
}

test('the desk checks a patient in; the physician bills, prescribes and finishes; the till collects', async ({
  page,
}) => {
  const pinned = new Date()
  pinned.setDate(pinned.getDate() - 1)
  pinned.setHours(10, 5, 0, 0)
  await page.clock.setFixedTime(pinned)

  await openDemoFacility(page)
  await page.getByRole('button', { name: fr.dashboard.scopeAll }).click()
  await expect(registerRow(page, '14:30').first()).toBeVisible({ timeout: 120_000 })
  await logoutFromWorkspace(page)

  await signIn(page, 'secretaire')
  const arriving = registerRow(page, '14:30').filter({ hasText: 'Dr Amadou Diallo' })
  const patientName = (await arriving.getByRole('button').first().textContent())?.trim() ?? ''
  expect(patientName).not.toBe('')
  await arriving.getByRole('button', { name: fr.appointment.checkIn }).click()
  await expect(arriving).toContainText(fr.dashboard.checkedInAt('10:05'))
  await logoutFromWorkspace(page)

  await signIn(page, 'medecin')
  await expect(page.getByRole('button', { name: fr.dashboard.scopeMine })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  const mine = registerRow(page, '14:30')
  await expect(mine).toContainText(patientName)
  await mine.getByRole('button', { name: fr.appointment.startVisit }).click()
  await page.getByLabel('Motif de consultation').fill('Fièvre depuis deux jours')
  // A keypad's dot, in a browser that does not speak the language of the screen.
  const temperature = page.getByRole('textbox', { name: /^Température/ })
  await temperature.pressSequentially('38.5')
  await temperature.press('Tab')
  await expect(temperature).toHaveValue('38,5')
  await page.getByRole('button', { name: fr.encounter.billConsultation }).click()
  await expect(page.getByRole('button', { name: fr.encounter.billConsultation })).toHaveCount(0)

  await page.getByRole('button', { name: fr.encounter.prescribe }).click()
  await page.getByPlaceholder(/Rechercher un médicament/).fill('paracétamol')
  await page
    .getByRole('button', { name: /Paracétamol comprimé 500 mg/ })
    .first()
    .click()
  await page.getByRole('textbox', { name: 'Posologie' }).fill('1 comprimé x3')
  const issue = page.getByRole('button', { name: /Émettre l.ordonnance/ })
  await expect(issue).toBeEnabled({ timeout: 30_000 })
  await issue.click()
  // Issuing from the visit returns to the encounter; the toast lives on the prescription screen.
  await expect(page.getByRole('button', { name: fr.encounter.finish })).toBeVisible({
    timeout: 30_000,
  })

  // Coded diagnosis required to finish. React Aria opens the list on ArrowDown; typing alone does not.
  const diagnosis = page.getByRole('combobox', { name: /Diagnostic codé/ })
  await diagnosis.click()
  await diagnosis.fill('Paludisme')
  await diagnosis.press('ArrowDown')
  await page.getByRole('option', { name: 'Paludisme', exact: true }).click()

  await page.getByRole('button', { name: fr.encounter.finish }).click()
  await expect(page.getByRole('button', { name: fr.encounter.finish })).toHaveCount(0)

  await page.getByRole('button', { name: fr.nav.dashboard }).click()
  await expect(registerRow(page, '14:30')).not.toContainText(fr.dashboard.inConsultation)
  await logoutFromWorkspace(page)

  await signIn(page, 'caissier')
  await expect(page.getByRole('button', { name: fr.dashboard.openCashDesk })).toBeVisible()
  await page.getByRole('button', { name: fr.dashboard.openCashDesk }).click()
  // Nearest ancestor of the patient name that holds a payment button.
  const line = page
    .getByRole('heading', { name: patientName, exact: true })
    .locator('xpath=ancestor::*[.//button[starts-with(normalize-space(.), "Encaisser ")]][1]')
  await line
    .getByRole('button', { name: /^Encaisser / })
    .first()
    .click()
  await expect(page.getByRole('heading', { name: fr.billing.receiptTitle })).toBeVisible()
})
