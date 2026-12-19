/**
 * Visual baselines for billing + imaging (light/dark). Separate from key-screen baselines so
 * regenerating these does not rewrite login/agenda/patients snapshots.
 */
import { expect } from '../fixtures'
import { openDemoFacility, openWorkspaceNav } from '../helpers'
import { visualRegression } from '../visual'
import { fr } from '@kenelafia/i18n/fr'

visualRegression(
  'billing and imaging',
  { maxDiffPixelRatio: 0.03, now: new Date('2026-10-13T10:42:00') },
  async ({ page, snap }) => {
    await openDemoFacility(page)

    // Cash-queue count is part of the accessible name (same as a11y-smoke).
    await openWorkspaceNav(page, new RegExp(`^${fr.nav.billing}`))
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
    // The queue loads after the heading: snap it loaded, with its count, not its skeleton.
    await expect(page.getByText(/^\d+ patients?$/)).toBeVisible()
    await snap('billing')

    await openWorkspaceNav(page, fr.nav.imaging)
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
    await snap('imaging')
  },
)
