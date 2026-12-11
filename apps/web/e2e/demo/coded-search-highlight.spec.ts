import type { Locator, Page } from '@playwright/test'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import { expectWorkspaceReady, logoutFromWorkspace, openDemoFacility } from '../helpers'

/**
 * The coded diagnosis search keeps DOM focus in the field. jsdom draws nothing, so only a browser
 * can check that the option the arrow keys reach is painted differently from one already chosen.
 */

const PASSWORD = 'DemoClinic2024!'

/**
 * The physician's second afternoon slot: on a shared server, `clinic-day.spec.ts` has already
 * checked in and finished the first one, 14:30, on the same pinned day.
 */
const SLOT = '14:50'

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

test('the coded diagnosis list paints the arrow-key choice apart from the one already stored', async ({
  page,
}) => {
  const pinned = new Date()
  pinned.setDate(pinned.getDate() - 1)
  pinned.setHours(10, 5, 0, 0)
  await page.clock.setFixedTime(pinned)

  await openDemoFacility(page)
  await page.getByRole('button', { name: fr.dashboard.scopeAll }).click()
  await expect(registerRow(page, SLOT).first()).toBeVisible({ timeout: 120_000 })
  await logoutFromWorkspace(page)

  await signIn(page, 'secretaire')
  const arriving = registerRow(page, SLOT).filter({ hasText: 'Dr Amadou Diallo' })
  await arriving.getByRole('button', { name: fr.appointment.checkIn }).click()
  await expect(arriving).toContainText(fr.dashboard.checkedInAt('10:05'))
  await logoutFromWorkspace(page)

  await signIn(page, 'medecin')
  await registerRow(page, SLOT).getByRole('button', { name: fr.appointment.startVisit }).click()

  const diagnosis = page.getByRole('combobox', { name: /Diagnostic codé/ })
  await expect(diagnosis).toBeVisible({ timeout: 60_000 })
  // Store a diagnosis first so the list later carries a selected option alongside the highlight.
  await diagnosis.click()
  await diagnosis.fill('diab')
  await diagnosis.press('ArrowDown')
  await page.getByRole('option').first().click()
  await expect(diagnosis).not.toHaveValue('')

  await diagnosis.click()
  await diagnosis.fill('diab')
  await page.mouse.move(0, 0)
  await diagnosis.press('ArrowDown')
  await diagnosis.press('ArrowDown')
  await expect(diagnosis).toBeFocused()

  const background = (option: Locator) => option.evaluate((el) => getComputedStyle(el).backgroundColor)
  const second = page.getByRole('option').nth(1)
  await expect(diagnosis).toHaveAttribute(
    'aria-activedescendant',
    (await second.getAttribute('id')) ?? 'the second option has no id',
  )
  // Same check as the command palette: the current option is painted, peers are not.
  const peerBg = await background(page.getByRole('option').nth(0))
  await expect.poll(() => background(second)).not.toBe(peerBg)
  // Class contract (unit test): highlight is `bg-fill`, selected is `bg-fill-strong`.
  expect(await second.getAttribute('class')).toMatch(/data-focused:bg-fill(?:\s|$)/)
  expect(await second.getAttribute('class')).not.toMatch(/data-focused:bg-fill-strong/)
})
