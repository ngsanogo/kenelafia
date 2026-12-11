import { describe, expect, it } from 'vitest'
import type { AccountProfile } from '@kenelafia/api-contract'
import { draftFromProfile } from './AccountPeople'
import { EMPTY_IDENTITY } from './IdentityForm'

const holder: AccountProfile = {
  id: '00000000-0000-4000-8000-0000000000b1',
  relationship: 'self',
  family: 'Diallo',
  given: 'Awa',
  birthDate: '1990-05-01',
  gender: 'female',
  phone: '+223 00 00 00 01',
}
const parent: AccountProfile = {
  id: '00000000-0000-4000-8000-0000000000b2',
  relationship: 'parent',
  family: 'Keita',
  given: 'Moussa',
  birthDate: '1950-01-20',
}

describe('the booking form filled from the account', () => {
  it('fills the holder’s own visit with their names, birth date, sex and number', () => {
    expect(draftFromProfile(holder, holder)).toEqual({
      ...EMPTY_IDENTITY,
      forRelative: false,
      family: 'Diallo',
      given: 'Awa',
      birthDate: '1990-05-01',
      gender: 'female',
      phone: '+223 00 00 00 01',
    })
  })

  it('fills a relative’s visit with theirs, and the holder as the one who books and is texted', () => {
    expect(draftFromProfile(parent, holder)).toEqual({
      ...EMPTY_IDENTITY,
      forRelative: true,
      family: 'Keita',
      given: 'Moussa',
      birthDate: '1950-01-20',
      phone: '+223 00 00 00 01',
      bookerFamily: 'Diallo',
      bookerGiven: 'Awa',
    })
  })

  it('leaves the booker to be typed when the account saved no details of its holder', () => {
    expect(draftFromProfile(parent, undefined)).toMatchObject({
      forRelative: true,
      phone: '',
      bookerFamily: '',
      bookerGiven: '',
    })
  })
})
