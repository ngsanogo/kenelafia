/**
 * The frame every visual spec shares. Baselines are pixels, rendered only in the pinned Playwright
 * image (`E2E_VISUAL=1`, the `visual` job of CI); a host browser skips them. A spec renders its screens
 * once in light and once in dark, at one viewport, with the install banner kept out of the way.
 */
import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { dismissInstallBanner, useColorScheme } from './helpers'

interface Screens {
  page: Page
  scheme: 'light' | 'dark'
  /** Compare the page with the baseline `<name>-<scheme>.png`, within the spec's tolerance or `maxDiffPixelRatio`. */
  snap: (name: string, maxDiffPixelRatio?: number) => Promise<void>
}

/**
 * One test per scheme, titled `<title>, <scheme>`. `now` pins the page's clock, for screens that
 * show "today". `maxDiffPixelRatio` is the share of pixels a screen may differ by: antialiasing
 * varies across CPU architectures.
 */
export function visualRegression(
  title: string,
  { maxDiffPixelRatio, now }: { maxDiffPixelRatio: number; now?: Date },
  screens: (screens: Screens) => Promise<void>,
): void {
  test.describe('visual regression', () => {
    test.skip(
      process.env.E2E_VISUAL !== '1',
      'baselines are rendered in the Playwright image: the visual job of CI',
    )
    test.use({ viewport: { width: 1280, height: 800 } })

    for (const scheme of ['light', 'dark'] as const) {
      test(`${title}, ${scheme}`, async ({ page }) => {
        if (now) {
          await page.clock.setFixedTime(now)
        }
        await useColorScheme(page, scheme)
        await dismissInstallBanner(page)
        await screens({
          page,
          scheme,
          snap: (name, ratio = maxDiffPixelRatio) =>
            expect(page).toHaveScreenshot(`${name}-${scheme}.png`, {
              animations: 'disabled',
              caret: 'hide',
              maxDiffPixelRatio: ratio,
            }),
        })
      })
    }
  })
}
