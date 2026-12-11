import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

/** Must call {@link setMotherLink} so caregivers get i18n errors, not only a domain throw. */
describe('PatientFamilyPanel mother-link wiring', () => {
  it('writes mother links only via setMotherLink / clearMotherLink', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const src = readFileSync(join(here, 'PatientFamilyPanel.tsx'), 'utf8')
    expect(src).toContain('setMotherLink')
    expect(src).toContain('clearMotherLink')
    expect(src).not.toMatch(/patients\.update\([^)]*motherId/)
  })
})
