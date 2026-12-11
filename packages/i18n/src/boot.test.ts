import { describe, expect, it } from 'vitest'
import { BOOT_TEXT } from './boot'
import { LOCALE_IDS } from './locale'

describe('the boot guard’s sentences', () => {
  it('are written in every embedded language, and translated', () => {
    for (const locale of LOCALE_IDS) {
      expect(BOOT_TEXT[locale].failed.length).toBeGreaterThan(20)
      expect(BOOT_TEXT[locale].retry.length).toBeGreaterThan(3)
    }
    expect(BOOT_TEXT.en.failed).not.toBe(BOOT_TEXT.fr.failed)
    expect(BOOT_TEXT.en.retry).not.toBe(BOOT_TEXT.fr.retry)
  })
})
