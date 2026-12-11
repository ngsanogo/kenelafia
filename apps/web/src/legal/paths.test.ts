import { describe, expect, it } from 'vitest'
import { isLegalDoc, legalDocFromPath, legalPath } from './paths'

describe('legal paths', () => {
  it('builds stable public addresses', () => {
    expect(legalPath()).toBe('/legal')
    expect(legalPath('mentions')).toBe('/legal/mentions')
    expect(legalPath('confidentialite')).toBe('/legal/confidentialite')
    expect(legalPath('cookies')).toBe('/legal/cookies')
    expect(legalPath('cgu')).toBe('/legal/cgu')
  })

  it('reads the document each address names', () => {
    expect(legalDocFromPath('/legal')).toBe('index')
    expect(legalDocFromPath('/legal/')).toBe('index')
    expect(legalDocFromPath('/legal/cookies')).toBe('cookies')
    expect(legalDocFromPath('/legal/cookies/')).toBe('cookies')
  })

  it('refuses unknown slugs so a typo does not pretend to be a legal page', () => {
    expect(legalDocFromPath('/legal/unknown')).toBe(null)
    expect(legalDocFromPath('/annuaire')).toBe(null)
    expect(isLegalDoc('cookies')).toBe(true)
    expect(isLegalDoc('privacy')).toBe(false)
  })
})
