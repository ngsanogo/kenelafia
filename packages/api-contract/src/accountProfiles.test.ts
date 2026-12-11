import { describe, expect, it } from 'vitest'
import { orderProfiles, parseAccountProfile } from './accountProfiles.js'
import { parseBookingRequest } from './onlineBooking.js'

const holder = { relationship: 'self', family: 'Diallo', given: 'Awa', phone: '+223 00 00 00 01' }
const child = { relationship: 'child', family: 'Diallo', given: 'Fanta', birthDate: '2021-03-14' }

describe('the people an account books for', () => {
  it('takes the holder with a number, and a relative with a birth date', () => {
    expect(parseAccountProfile(holder)).toEqual({ ok: true, value: holder })
    expect(parseAccountProfile({ ...child, gender: 'female', given: '  Fanta ' })).toEqual({
      ok: true,
      value: { ...child, gender: 'female' },
    })
  })

  it('refuses a relative without a birth date, or with a number of their own', () => {
    expect(parseAccountProfile({ ...child, birthDate: '' })).toEqual({ ok: false, field: 'birthDate' })
    expect(parseAccountProfile({ ...child, phone: '+223 00 00 00 02' })).toEqual({
      ok: false,
      field: 'phone',
    })
  })

  it('refuses the holder without a number to text', () => {
    expect(parseAccountProfile({ ...holder, phone: '' })).toEqual({ ok: false, field: 'phone' })
    expect(parseAccountProfile({ ...holder, phone: 'call me' })).toEqual({ ok: false, field: 'phone' })
  })

  it('names the field at fault, and takes no relation it does not know', () => {
    expect(parseAccountProfile(null)).toEqual({ ok: false, field: 'relationship' })
    expect(parseAccountProfile({ ...child, relationship: 'neighbour' })).toEqual({
      ok: false,
      field: 'relationship',
    })
    expect(parseAccountProfile({ ...child, family: 'D1allo' })).toEqual({ ok: false, field: 'family' })
    expect(parseAccountProfile({ ...child, given: '' })).toEqual({ ok: false, field: 'given' })
    expect(parseAccountProfile({ ...child, birthDate: '2021-02-30' })).toEqual({
      ok: false,
      field: 'birthDate',
    })
    expect(parseAccountProfile({ ...child, birthDate: 20210314 })).toEqual({
      ok: false,
      field: 'birthDate',
    })
    expect(parseAccountProfile({ ...child, gender: 'f' })).toEqual({ ok: false, field: 'gender' })
    expect(parseAccountProfile({ ...holder, phone: 112233 })).toEqual({ ok: false, field: 'phone' })
  })

  it('lists the holder first, then the relatives as they were added', () => {
    const people = [
      { relationship: 'child', id: 'a' },
      { relationship: 'self', id: 'b' },
      { relationship: 'parent', id: 'c' },
    ] as const
    expect(orderProfiles(people).map((p) => p.id)).toEqual(['b', 'a', 'c'])
  })

  it('carries the profile a signed-in booking is for, and refuses one that is not an id', () => {
    const request = {
      motiveId: '00000000-0000-4000-8000-0000000000a1',
      start: '2026-10-13T09:00:00',
      returning: false,
      smsReminders: false,
      identity: { family: 'Diallo', given: 'Awa', phone: '+223 00 00 00 01' },
    }
    const profileId = '00000000-0000-4000-8000-0000000000b1'
    expect(parseBookingRequest({ ...request, profileId })).toMatchObject({
      ok: true,
      value: { profileId },
    })
    expect(parseBookingRequest({ ...request, profileId: 'me' })).toEqual({
      ok: false,
      field: 'profileId',
    })
    const plain = parseBookingRequest(request)
    expect(plain.ok && 'profileId' in plain.value).toBe(false)
  })
})
