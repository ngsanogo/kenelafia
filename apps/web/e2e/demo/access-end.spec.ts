import type { Locator, Page } from '@playwright/test'
import type { FacilityMfaUsersResponse } from '@kenelafia/api-contract'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import { logoutFromWorkspace, openDemoFacility, openWorkspaceNav } from '../helpers'

/**
 * Demo promise (CONTRIBUTING): `stagiaire` is a temporary account — she is told at sign-in, and
 * Settings › Users shows her last day. Locks the ADR 0001 banner and roster badge end to end.
 */
test.describe('temporary account access ending', () => {
  test('stagiaire sees the access-ending banner; admin sees her last-day badge', async ({ page }) => {
    await openDemoFacility(page, 'stagiaire')
    // Banner is a status alert; date depends on when the demo was seeded (accessEndsInDays: 5).
    await expect(
      page.getByRole('status').filter({ hasText: /accès à cet établissement se termine/i }),
    ).toBeVisible({
      timeout: 120_000,
    })
    await logoutFromWorkspace(page)

    await openDemoFacility(page, 'admin')
    await openWorkspaceNav(page, fr.nav.settings)
    await page.getByRole('button', { name: fr.settings.pages.team.title }).click()
    await expect(page.getByRole('heading', { name: fr.settings.usersTitle })).toBeVisible()
    const row = page.getByRole('row').filter({ hasText: 'Awa Sangaré' })
    await expect(row).toBeVisible({ timeout: 60_000 })
    await expect(row.getByText(/Dernier jour :/)).toBeVisible()
  })
})

/**
 * Whoever acts on the last row of the roster reads the outcome without scrolling, even when the
 * act removes the row (a deactivation).
 */
test('the outcome of an act on the last account of the roster is on screen', async ({ page }) => {
  test.skip(
    process.env.E2E_REQUIRE_API === '1',
    'a layout check: on a shared server it would close a real account, after a password prompt',
  )
  await page.setViewportSize({ width: 1280, height: 720 })
  await openDemoFacility(page, 'admin')
  await openWorkspaceNav(page, fr.nav.settings)
  await page.getByRole('button', { name: fr.settings.pages.team.title }).click()

  const roster = page.getByRole('table', { name: fr.settings.usersTitle, exact: true })
  const deactivate = roster.getByRole('button', {
    name: new RegExp(`^${fr.settings.usersDeactivate} — `),
  })
  await expect(deactivate.last()).toBeVisible({ timeout: 60_000 })
  const name = ((await deactivate.last().getAttribute('aria-label')) ?? '').split(' — ')[1]
  await deactivate.last().click()
  await roster.getByRole('button', { name: fr.settings.usersDeactivate, exact: true }).click()

  const outcome = page.getByText(fr.settings.usersDeactivated.replace('{name}', name))
  await expect(outcome).toBeVisible()
  await expect(outcome).toBeInViewport({ ratio: 1 })
})

/** The site id and every account id of the demo practice, as its local database keys them. */
async function demoIds(page: Page): Promise<{ siteId: string; userIds: string[] }> {
  return page.evaluate(async () => {
    const answer = <T>(request: IDBRequest<T>): Promise<T> =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
      })
    const db = await answer(indexedDB.open('kenelafia-demo-cdb'))
    try {
      const read = db.transaction(['singletons', 'users'])
      const [site, userIds] = await Promise.all([
        answer(read.objectStore('singletons').get('site') as IDBRequest<{ siteId: string }>),
        answer(read.objectStore('users').getAllKeys()),
      ])
      return { siteId: site.siteId, userIds: userIds.map(String) }
    } finally {
      db.close()
    }
  })
}

/**
 * The two-factor column shows only when a server answers, and this bundle has none: its one answer
 * is given here, for the accounts the demo really has.
 */
test('the role and the two-factor choice of an account read in full at 1280 px', async ({ page }) => {
  test.skip(
    process.env.E2E_REQUIRE_API === '1',
    'a layout check: its made-up session token would replace the real one',
  )
  await page.setViewportSize({ width: 1280, height: 720 })
  await openDemoFacility(page, 'admin')
  const { siteId, userIds } = await demoIds(page)
  const answer: FacilityMfaUsersResponse = {
    siteEnabled: true,
    siteMandatory: false,
    serverTime: new Date().toISOString(),
    users: userIds.map((userId) => ({
      userId,
      username: 'demo',
      name: 'demo',
      mfaMode: 'inherit',
      totpEnrolled: false,
      passkeyEnrolled: false,
      lastSuccessfulLoginAt: null,
    })),
  }
  await page.route('**/api/v1/facility/mfa/users', (route) => route.fulfill({ json: answer }))
  await page.evaluate((key) => sessionStorage.setItem(key, 'e2e'), `kenelafia.sync.token.${siteId}`)
  await openWorkspaceNav(page, fr.nav.settings)
  await page.getByRole('button', { name: fr.settings.pages.team.title }).click()

  const roster = page.getByRole('table', { name: fr.settings.usersTitle, exact: true })
  const twoFactor = roster.locator('select').filter({ hasText: fr.settings.mfaInherit }).first()
  await expect(twoFactor).toBeVisible({ timeout: 60_000 })
  await expect(twoFactor).toHaveValue('inherit')
  const role = roster
    .locator('select')
    .filter({ hasText: fr.settings.usersRoleMedicalSecretary })
    .first()
  const region = page.getByRole('region', { name: fr.settings.usersTitle, exact: true })

  // Each computer has its own system font: the second pass uses a wide one on every platform.
  for (const font of ['the system font', 'a wide font']) {
    if (font === 'a wide font') {
      // Through the DOM: the Content-Security-Policy refuses an added style sheet, as it should.
      await page.evaluate(() => {
        const wide = "Verdana, 'DejaVu Sans', sans-serif"
        document.documentElement.style.setProperty('--font-sans', wide, 'important')
      })
    }
    for (const select of [role, twoFactor]) {
      const { widest, available } = await roomFor(select)
      expect(widest, font).toBeGreaterThan(40)
      expect(available, font).toBeGreaterThanOrEqual(widest)
    }
    // The room is there: nothing is gained by scrolling the table sideways.
    const hidden = await region.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(hidden, font).toBeLessThanOrEqual(0)
  }
})

/** The width its longest choice needs, arrow included, and the width the select gives it. */
async function roomFor(select: Locator): Promise<{ widest: number; available: number }> {
  return select.evaluate((el: HTMLSelectElement) => {
    const style = getComputedStyle(el)
    const pen = document.createElement('canvas').getContext('2d')
    if (!pen) throw new Error('no 2D canvas')
    pen.font = style.font
    // The browser draws its arrow inside the content box.
    const arrow = 20
    const labels = Array.from(el.options, (option) => pen.measureText(option.text).width)
    return {
      widest: Math.max(...labels) + arrow,
      available: el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
    }
  })
}
