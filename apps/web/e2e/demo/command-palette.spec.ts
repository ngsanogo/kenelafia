import type { Locator } from '@playwright/test'
import { fr } from '@kenelafia/i18n/fr'
import { test, expect } from '../fixtures'
import { openDemoFacility } from '../helpers'

/**
 * The palette with a real keyboard. The focus stays in the field, so the current option is told
 * apart by `aria-activedescendant` for a screen reader and by its background for everybody else:
 * jsdom draws nothing, so only a browser can check the second one.
 */
test('the palette shows and announces the option the arrow keys reach, and Enter runs it', async ({
  page,
}) => {
  await openDemoFacility(page)
  await page.keyboard.press('Control+k')
  const palette = page.getByRole('dialog', { name: fr.commandPalette.title })
  const field = palette.getByLabel(fr.commandPalette.title).and(page.locator('input'))
  await expect(field).toBeFocused()

  const background = (option: Locator) => option.evaluate((el) => getComputedStyle(el).backgroundColor)
  // Away from the list: a hovered option has a background of its own.
  await page.mouse.move(0, 0)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  const second = palette.getByRole('option').nth(1)
  await expect(field).toHaveAttribute(
    'aria-activedescendant',
    (await second.getAttribute('id')) ?? 'the second option has no id',
  )
  await expect(field).toBeFocused()
  const others = await background(palette.getByRole('option').nth(2))
  await expect.poll(() => background(second)).not.toBe(others)

  await field.fill('parametres')
  await expect(palette.getByRole('option')).toHaveText([fr.nav.settings])
  await expect(field).toHaveAttribute('aria-activedescendant', /.+/)
  await page.keyboard.press('Enter')
  await expect(palette).toBeHidden()
  await expect(page.getByRole('button', { name: fr.settings.pages.team.title })).toBeVisible()
})

test('Escape closes the palette at once, even with a search typed', async ({ page }) => {
  await openDemoFacility(page)
  await page.keyboard.press('Control+k')
  const palette = page.getByRole('dialog', { name: fr.commandPalette.title })
  await expect(palette).toBeVisible()
  await page.keyboard.type('agenda')
  await page.keyboard.press('Escape')
  await expect(palette).toBeHidden()
})
