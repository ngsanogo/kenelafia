import { describe, expect, it } from 'vitest'
import { legacyBookingPath, publicBookingPath, publicBookingUrl } from './publicRoute'

describe('publicBookingUrl', () => {
  it('builds the shareable link on the patient page’s own path', () => {
    expect(publicBookingUrl('demo-cdb', 'https://soins.example')).toBe(
      'https://soins.example/rdv/demo-cdb',
    )
    expect(publicBookingPath('a b')).toBe('/rdv/a%20b')
  })
})

describe('legacyBookingPath', () => {
  it('sends an old hash link to the page’s path, and leaves every other hash alone', () => {
    expect(legacyBookingPath('#/rdv/cabinet-1')).toBe('/rdv/cabinet-1')
    expect(legacyBookingPath('#/rdv/cabinet-1?x=1')).toBe('/rdv/cabinet-1')
    expect(legacyBookingPath('#/compte')).toBeNull()
    expect(legacyBookingPath('')).toBeNull()
  })

  it('sends a link that names no usable practice to the bare page, which asks for the right link', () => {
    expect(legacyBookingPath('#/rdv')).toBe('/rdv/')
    expect(legacyBookingPath('#/rdv/has space')).toBe('/rdv/')
    expect(legacyBookingPath('#/rdv/%E0%A4%A')).toBe('/rdv/')
  })
})
