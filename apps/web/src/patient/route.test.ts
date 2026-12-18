import { describe, expect, it } from 'vitest'
import {
  CLINICAL_APP_PATH,
  accountPath,
  clinicalAppHref,
  directorySearchPath,
  patientPageOf,
  siteIdFromPath,
} from './route'

describe('siteIdFromPath', () => {
  it('reads the practice from the page’s address', () => {
    expect(siteIdFromPath('/rdv/demo-cdb')).toBe('demo-cdb')
    expect(siteIdFromPath('/rdv/demo-cdb/')).toBe('demo-cdb')
    expect(siteIdFromPath('/cabinet/demo-cdb')).toBe('demo-cdb')
  })

  it('names no practice for an address the server could not know', () => {
    for (const path of [
      '/rdv/',
      '/rdv',
      '/rdv/a%20b',
      '/rdv/%E0%A4%A',
      '/rdv/a/b',
      '/patient.html',
      '/cabinet/',
      '/annuaire',
      '/',
    ]) {
      expect(siteIdFromPath(path), path).toBe('')
    }
  })
})

describe('patientPageOf', () => {
  it('opens the page each address names', () => {
    expect(patientPageOf('/')).toBe('home')
    expect(patientPageOf('')).toBe('home')
    expect(patientPageOf('/rdv/demo-cdb')).toBe('booking')
    expect(patientPageOf('/r/AbCdEfGhIjKlMnOpQrStUv')).toBe('manage')
    expect(patientPageOf('/r')).toBe('manage')
    expect(patientPageOf('/cabinet/demo-cdb')).toBe('profile')
    expect(patientPageOf('/annuaire')).toBe('directory')
    expect(patientPageOf('/annuaire/')).toBe('directory')
    expect(patientPageOf('/legal')).toBe('legal')
    expect(patientPageOf('/legal/cookies')).toBe('legal')
    expect(patientPageOf('/professionnels')).toBe('professionals')
    expect(patientPageOf('/professionnels/')).toBe('professionals')
    expect(patientPageOf('/compte')).toBe('account')
    expect(patientPageOf('/compte/')).toBe('account')
  })

  it('names any other address as a page that does not exist', () => {
    for (const path of ['/rendez-vous', '/n-importe-quoi', '/compte/x', '/rdvx', '/patient.html']) {
      expect(patientPageOf(path), path).toBe('not-found')
    }
  })
})

describe('public doors', () => {
  it('names the clinical app under /pro, and the account a patient reads as /patient', () => {
    expect(CLINICAL_APP_PATH).toBe('/pro')
    expect(clinicalAppHref()).toBe('/pro/')
    expect(accountPath()).toBe('/patient')
  })

  it('builds a shareable directory address from a search', () => {
    expect(directorySearchPath({})).toBe('/annuaire')
    expect(directorySearchPath({ city: 'Demo' })).toBe('/annuaire?ville=Demo')
    expect(directorySearchPath({ specialty: 'general-practice' })).toBe(
      '/annuaire?specialite=general-practice',
    )
    expect(directorySearchPath({ city: 'Demo', specialty: 'midwifery' })).toBe(
      '/annuaire?ville=Demo&specialite=midwifery',
    )
    expect(
      directorySearchPath({
        specialty: 'pediatrics',
        box: { north: 13.1, south: 12.4, east: -7.8, west: -8.2 },
      }),
    ).toBe('/annuaire?specialite=pediatrics&nord=13.1&sud=12.4&est=-7.8&ouest=-8.2')
  })
})
