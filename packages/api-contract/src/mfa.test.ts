import { describe, expect, it } from 'vitest'
import { isMfaMode, mfaChallengeOwed, mfaRequiredForUser, mfaRequirement } from './mfa.js'

describe('mfaRequiredForUser', () => {
  it('follows the site flag on inherit', () => {
    expect(mfaRequiredForUser(true, 'inherit')).toBe(true)
    expect(mfaRequiredForUser(false, 'inherit')).toBe(false)
  })

  it('lets an administrator require MFA when the site leaves it off', () => {
    expect(mfaRequiredForUser(false, 'required')).toBe(true)
  })

  it('lets an administrator exempt a person when the site requires it', () => {
    expect(mfaRequiredForUser(true, 'off')).toBe(false)
  })

  it('rejects unknown modes', () => {
    expect(isMfaMode('inherit')).toBe(true)
    expect(isMfaMode('maybe')).toBe(false)
  })
})

describe('mfaRequirement', () => {
  it('names the administrator for a personal required, even when the site also requires it', () => {
    expect(mfaRequirement(true, 'required')).toBe('administrator')
    expect(mfaRequirement(false, 'required')).toBe('administrator')
  })

  it('names the site only on inherit with the flag on', () => {
    expect(mfaRequirement(true, 'inherit')).toBe('site')
    expect(mfaRequirement(false, 'inherit')).toBeNull()
  })

  it('names nobody for an exempt person', () => {
    expect(mfaRequirement(true, 'off')).toBeNull()
  })
})

describe('the facility-wide mandate', () => {
  it('overrides a personal `off` exemption and names the facility as the requirer', () => {
    expect(mfaRequirement(true, 'off', true)).toBe('site')
    expect(mfaRequirement(false, 'inherit', true)).toBe('site')
    expect(mfaChallengeOwed(true, 'off', false, true)).toBe(true)
  })

  it('still names an administrator who explicitly required it', () => {
    expect(mfaRequirement(true, 'required', true)).toBe('administrator')
  })

  it('changes nothing when it is not set', () => {
    expect(mfaRequirement(true, 'off', false)).toBeNull()
    expect(mfaChallengeOwed(true, 'off', false)).toBe(false)
  })
})

describe('mfaChallengeOwed', () => {
  it('challenges a person who enrolled themselves, whatever the requirement', () => {
    expect(mfaChallengeOwed(false, 'inherit', true)).toBe(true)
    // An exemption lifts the requirement, not a factor the person chose to add.
    expect(mfaChallengeOwed(true, 'off', true)).toBe(true)
  })

  it('challenges a person who is required but not enrolled yet (enrolment at sign-in)', () => {
    expect(mfaChallengeOwed(true, 'inherit', false)).toBe(true)
    expect(mfaChallengeOwed(false, 'required', false)).toBe(true)
  })

  it('does not challenge a person nobody requires and who never enrolled', () => {
    expect(mfaChallengeOwed(false, 'inherit', false)).toBe(false)
    expect(mfaChallengeOwed(true, 'off', false)).toBe(false)
  })
})
