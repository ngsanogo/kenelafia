import type { Page } from '@playwright/test'
import { expect } from './fixtures'
import { fr } from '@kenelafia/i18n/fr'

/** Neutralize the PWA install banner so it does not cover forms during E2E. */
export async function dismissInstallBanner(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('kenelafia:install-dismissed', '1')
    } catch {
      /* storage unavailable — harmless */
    }
  })
}

/**
 * Render in `scheme`, as a user who chose it would see it. The app keeps its own light / dark /
 * system choice and starts in light, so emulating the system's scheme alone changes nothing on
 * screen: the choice is stored before the first script runs, and the system's scheme is emulated
 * to match.
 */
export async function useColorScheme(page: Page, scheme: 'light' | 'dark'): Promise<void> {
  await page.addInitScript((value) => {
    try {
      localStorage.setItem('kenelafia:color-scheme', value)
    } catch {
      /* storage unavailable: the app then renders its default, and the baseline shows it */
    }
  }, scheme)
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
}

/**
 * Workspace ready when Patients is a bar link or the phone menu that replaces it when the row
 * folds (by measurement, not breakpoint).
 */
export async function expectWorkspaceReady(page: Page): Promise<void> {
  const patients = page.getByRole('button', { name: fr.nav.patients, exact: true })
  const menu = page.getByRole('button', { name: fr.topBar.openMenu })
  // Prefer bar when showing; `.or()` of both violates strict mode during a fold race.
  await expect.poll(async () => (await patients.isVisible()) || (await menu.isVisible())).toBe(true)
}

/**
 * Open a nav destination. Prefer the menu when folded (bar links stay in DOM as hidden and race
 * ResizeObserver); otherwise click the bar. Prefer the module sheet by nav label so a lock dialog
 * is not searched.
 */
export async function openWorkspaceNav(page: Page, name: string | RegExp): Promise<void> {
  const exact = typeof name === 'string'
  const menuBtn = page.getByRole('button', { name: fr.topBar.openMenu })
  const moduleMenu = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('navigation', { name: fr.topBar.mainNav }) })
  const viaMenu = async () => {
    await menuBtn.click()
    await moduleMenu.getByRole('button', { name, exact }).click()
  }
  if (await menuBtn.isVisible().catch(() => false)) {
    await viaMenu()
    return
  }
  try {
    await page.getByRole('button', { name, exact }).click({ timeout: 5_000 })
  } catch {
    await viaMenu()
  }
}

/**
 * Boot the DEMO bundle and sign in. Bootstrap wait has its own 300 s budget — do not raise
 * the global expect timeout. Labels from `fr.ts`.
 */
export async function openDemoFacility(
  page: Page,
  username = 'admin',
  password = 'DemoClinic2024!',
): Promise<void> {
  await dismissInstallBanner(page)
  // Clinical door: `/` is the patient home.
  await page.goto('/pro/')

  const userField = page.getByLabel(fr.login.username)
  await expect(userField).toBeVisible({ timeout: 300_000 })
  await userField.fill(username)
  // `exact`: show-password button also names the password.
  await page.getByLabel(fr.login.password, { exact: true }).fill(password)
  await page.getByRole('button', { name: fr.login.submit }).click()

  await expectWorkspaceReady(page)
}

/**
 * Wait until demo cohort lands. Empty list is legitimate while `ensureDemoExhaustive` writes
 * (own 240 s budget) — distinguishes "seed unfinished" from "named patient missing".
 */
export async function waitForDemoPatientList(page: Page): Promise<void> {
  await openWorkspaceNav(page, fr.nav.patients)
  await expect(page.getByText(fr.patient.empty)).toBeHidden({ timeout: 240_000 })
}

/**
 * First launch: enrollment form, or workspace selector if a facility already exists in this browser.
 */
export async function openFirstEnrollment(page: Page): Promise<void> {
  // Enrollment is on the clinical document under `/pro/`.
  await page.goto('/pro/')
  const setupHeading = page.getByRole('heading', { name: fr.enrollment.title })
  const pickerHeading = page.getByRole('heading', { name: fr.workspaces.title })
  await expect(setupHeading.or(pickerHeading)).toBeVisible()
  if (await setupHeading.isVisible()) return

  await page.getByRole('button', { name: fr.workspaces.create }).click()
  await expect(setupHeading).toBeVisible()
}

/**
 * Local enrollment form + recovery-key step. Labels from `fr.ts`.
 */
export async function enrollFacility(
  page: Page,
  input: { siteName: string; codePrefix: string; adminName: string; password: string },
): Promise<void> {
  await expect(page.getByRole('heading', { name: fr.enrollment.title })).toBeVisible()
  await page.getByLabel(fr.enrollment.siteName).fill(input.siteName)
  await page.getByLabel(fr.enrollment.codePrefix).fill(input.codePrefix)
  await page.getByLabel(fr.enrollment.userName).fill(input.adminName)
  await expect(page.getByLabel(fr.enrollment.username)).not.toHaveValue('')
  await page.getByLabel(fr.enrollment.password, { exact: true }).fill(input.password)
  await page.getByLabel(fr.enrollment.passwordConfirm, { exact: true }).fill(input.password)
  await page.getByRole('button', { name: fr.enrollment.submit }).click()
  await completeRecoveryStep(page)
}

/** Sign out from the workspace header (icon button with accessible label). */
export async function logoutFromWorkspace(page: Page): Promise<void> {
  await page.getByRole('button', { name: fr.header.logoutAria }).click()
  // Logout flushes sync under the leaving role before clearing tokens; wait for the sign-in door.
  const userField = page.getByLabel(fr.login.username)
  const switchUser = page.getByRole('button', { name: fr.login.switchUser })
  for (let i = 0; i < 240; i++) {
    if (await userField.isVisible().catch(() => false)) return
    if (await switchUser.isVisible().catch(() => false)) {
      await switchUser.click()
      await expect(userField).toBeVisible({ timeout: 60_000 })
      return
    }
    await page.waitForTimeout(500)
  }
  await expect(userField).toBeVisible({ timeout: 1_000 })
}

/** Recovery key step after enrollment — checkbox only when a key is shown. */
async function completeRecoveryStep(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: fr.enrollment.recoveryTitle })).toBeVisible()
  const ack = page.getByRole('checkbox')
  if (await ack.isVisible().catch(() => false)) await ack.check()
  await page.getByRole('button', { name: fr.enrollment.recoveryContinue }).click()
  await expectWorkspaceReady(page)
}
