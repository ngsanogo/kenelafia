// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { loadMfaTrust, loadMfaTrustForAccount, rememberAccountEntry, saveMfaTrust } from './mfaTrust'

afterEach(() => {
  localStorage.clear()
})

describe('remembered-workstation secrets', () => {
  it('keeps one secret per person, so a shared workstation does not overwrite anyone', () => {
    saveMfaTrust('site-a', 'awa', 'secret-awa')
    saveMfaTrust('site-a', 'moussa', 'secret-moussa')
    expect(loadMfaTrust('site-a', 'awa')).toBe('secret-awa')
    expect(loadMfaTrust('site-a', 'moussa')).toBe('secret-moussa')
    saveMfaTrust('site-a', 'awa', 'secret-awa-2')
    expect(loadMfaTrust('site-a', 'awa')).toBe('secret-awa-2')
    expect(loadMfaTrust('site-a', 'moussa')).toBe('secret-moussa')
  })

  it('keeps establishments apart', () => {
    saveMfaTrust('site-a', 'awa', 'secret-a')
    expect(loadMfaTrust('site-b', 'awa')).toBeUndefined()
  })

  it('has nothing for an unknown site or person, so the server asks for a code', () => {
    expect(loadMfaTrust(undefined, 'awa')).toBeUndefined()
    expect(loadMfaTrust('site-a', undefined)).toBeUndefined()
    expect(loadMfaTrust('site-a', 'nobody')).toBeUndefined()
  })

  it('finds the secret of the person an account entered as', () => {
    saveMfaTrust('site-a', 'facility-user-1', 'secret-1')
    expect(loadMfaTrustForAccount('site-a', 'dr.awa')).toBeUndefined()
    rememberAccountEntry('site-a', 'dr.awa', 'facility-user-1')
    expect(loadMfaTrustForAccount('site-a', 'dr.awa')).toBe('secret-1')
    expect(loadMfaTrust('site-a', 'facility-user-1')).toBe('secret-1')
  })

  it('survives what a sign-out clears, because it lives in localStorage', () => {
    saveMfaTrust('site-a', 'awa', 'secret-awa')
    sessionStorage.clear()
    expect(loadMfaTrust('site-a', 'awa')).toBe('secret-awa')
  })

  it('treats corrupt or oversized stored values as nothing remembered', () => {
    localStorage.setItem('kenelafia.mfaTrust.site-a', '{not json')
    expect(loadMfaTrust('site-a', 'awa')).toBeUndefined()
    localStorage.setItem(
      'kenelafia.mfaTrust.site-a',
      JSON.stringify({ users: { awa: 'x'.repeat(500), moussa: 42 }, accounts: [] }),
    )
    expect(loadMfaTrust('site-a', 'awa')).toBeUndefined()
    expect(loadMfaTrust('site-a', 'moussa')).toBeUndefined()
    saveMfaTrust('site-a', 'awa', 'y'.repeat(500))
    expect(loadMfaTrust('site-a', 'awa')).toBeUndefined()
  })
})
