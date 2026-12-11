import { describe, expect, it } from 'vitest'
import {
  addIsoDays,
  bookingWindow,
  cliniciansFor,
  isWallClock,
  motivesFor,
  parseBookingIdentity,
  parseBookingRequest,
  phoneKey,
  requestedDays,
  type PublicClinician,
  type PublicMotive,
} from './onlineBooking.js'

const MOTIVE = '00000000-0000-4000-8000-0000000000a1'
const DR = '00000000-0000-4000-8000-0000000000d1'

const identity = { family: 'Traoré', given: 'Awa', phone: '+223 00 70 00 00' }

describe('parseBookingIdentity', () => {
  it('needs only the names and a phone number, and drops what was left empty', () => {
    expect(parseBookingIdentity({ ...identity, birthDate: ' ', reason: '' })).toEqual({
      ok: true,
      value: identity,
    })
  })

  it('keeps a birth date, a sex and the patient’s own words when given', () => {
    expect(
      parseBookingIdentity({ ...identity, birthDate: '1990-04-12', gender: 'female', reason: 'Toux' }),
    ).toEqual({
      ok: true,
      value: { ...identity, birthDate: '1990-04-12', gender: 'female', reason: 'Toux' },
    })
  })

  it('names the first field at fault', () => {
    expect(parseBookingIdentity({ ...identity, given: '42' })).toEqual({ ok: false, field: 'given' })
    expect(parseBookingIdentity({ ...identity, phone: '12' })).toEqual({ ok: false, field: 'phone' })
    expect(parseBookingIdentity({ ...identity, birthDate: '1990-02-31' })).toEqual({
      ok: false,
      field: 'birthDate',
    })
    expect(parseBookingIdentity({ ...identity, gender: 'x' })).toEqual({ ok: false, field: 'gender' })
    expect(parseBookingIdentity({ ...identity, reason: 'x'.repeat(201) })).toEqual({
      ok: false,
      field: 'reason',
    })
  })

  it('names who booked for a relative, and then needs the patient’s birth date', () => {
    const child = { family: 'Traoré', given: 'Fanta', phone: '+223 00 70 00 00' }
    expect(
      parseBookingIdentity({
        ...child,
        birthDate: '2021-03-02',
        bookedBy: { family: ' Traoré ', given: 'Awa' },
      }),
    ).toEqual({
      ok: true,
      value: { ...child, birthDate: '2021-03-02', bookedBy: { family: 'Traoré', given: 'Awa' } },
    })
    expect(parseBookingIdentity({ ...child, bookedBy: { family: 'Traoré', given: 'Awa' } })).toEqual({
      ok: false,
      field: 'birthDate',
    })
    expect(
      parseBookingIdentity({
        ...child,
        birthDate: '2021-03-02',
        bookedBy: { family: 'Traoré', given: '1' },
      }),
    ).toEqual({ ok: false, field: 'bookedBy' })
    expect(parseBookingIdentity({ ...child, birthDate: '2021-03-02', bookedBy: 'Awa' })).toEqual({
      ok: false,
      field: 'bookedBy',
    })
  })
})

describe('parseBookingRequest', () => {
  const request = {
    motiveId: MOTIVE,
    start: '2026-10-13T09:00:00',
    returning: false,
    smsReminders: true,
    identity,
  }

  it('reads a request for the first clinician free, and one for a named clinician', () => {
    expect(parseBookingRequest(request)).toEqual({ ok: true, value: request })
    expect(parseBookingRequest({ ...request, clinicianId: DR })).toEqual({
      ok: true,
      value: { ...request, clinicianId: DR },
    })
  })

  it('refuses a time that is not a wall clock, and an answer left out', () => {
    expect(parseBookingRequest({ ...request, start: '2026-10-13T09:00:00Z' })).toEqual({
      ok: false,
      field: 'start',
    })
    expect(parseBookingRequest({ ...request, returning: 'yes' })).toEqual({
      ok: false,
      field: 'returning',
    })
    expect(parseBookingRequest({ ...request, clinicianId: 'dr' })).toEqual({
      ok: false,
      field: 'clinicianId',
    })
    expect(parseBookingRequest({ ...request, identity: { ...identity, family: '' } })).toEqual({
      ok: false,
      field: 'family',
    })
  })
})

describe('isWallClock', () => {
  it('accepts a real local time and nothing with a zone or an impossible day', () => {
    expect(isWallClock('2026-10-13T09:00:00')).toBe(true)
    expect(isWallClock('2026-02-30T09:00:00')).toBe(false)
    expect(isWallClock('2026-10-13T09:00:00.000Z')).toBe(false)
  })
})

describe('phoneKey', () => {
  it('gives one key to a number however it was typed at the facility', () => {
    // A number nobody holds: none of Mali's plan begins with 0. Its zero drops like a trunk zero,
    // so the last spelling is the same number typed without it.
    const keys = ['+223 07 00 00 00', '00223 07000000', '07.00.00.00', '7 00 00 00'].map((p) =>
      phoneKey(p, '+223'),
    )
    expect(new Set(keys)).toEqual(new Set(['7000000']))
  })

  it('keeps another country’s code, and works without a calling code', () => {
    // From a block the French regulator keeps for fiction and never assigns.
    expect(phoneKey('+33 6 39 98 12 34', '+223')).toBe('+33639981234')
    expect(phoneKey('06 39 98 12 34')).toBe('639981234')
  })
})

describe('bookingWindow and requestedDays', () => {
  const window = bookingWindow({ horizonDays: 10, minLeadMinutes: 90 }, '2026-10-12T23:00:00')

  it('opens from now plus the lead time, through the horizon, today included', () => {
    expect(window).toEqual({
      today: '2026-10-12',
      lastDate: '2026-10-21',
      earliest: '2026-10-13T00:30:00',
    })
  })

  it('clips a requested week to the window', () => {
    expect(requestedDays('2026-10-10', 3, window)).toEqual(['2026-10-12', '2026-10-13', '2026-10-14'])
    expect(requestedDays('2026-10-20', 7, window)).toEqual(['2026-10-20', '2026-10-21'])
    expect(requestedDays('2026-10-22', 7, window)).toEqual([])
  })
})

describe('motivesFor and cliniciansFor', () => {
  const motive = (id: string, audience: PublicMotive['audience']): PublicMotive => ({
    id,
    label: id,
    durationMinutes: 15,
    audience,
    clinicianIds: ['a', 'b'],
  })
  const clinician = (id: string, acceptsNewPatients: boolean): PublicClinician => ({
    id,
    name: id,
    languages: [],
    acceptsNewPatients,
  })

  it('keeps the follow-up motives to patients the facility knows', () => {
    const motives = [motive('first', 'public'), motive('follow-up', 'returning')]
    expect(motivesFor(motives, false).map((m) => m.id)).toEqual(['first'])
    expect(motivesFor(motives, true).map((m) => m.id)).toEqual(['first', 'follow-up'])
  })

  it('offers a new patient only the clinicians who take new patients, among those who take the motive', () => {
    const catalog = { clinicians: [clinician('a', false), clinician('b', true), clinician('c', true)] }
    expect(cliniciansFor(catalog, motive('m', 'public'), false).map((c) => c.id)).toEqual(['b'])
    expect(cliniciansFor(catalog, motive('m', 'public'), true).map((c) => c.id)).toEqual(['a', 'b'])
  })
})

describe('the booking window counts days across months and years', () => {
  const policy = { horizonDays: 15, minLeadMinutes: 60 }

  it('closes the horizon on the right day across the end of a month', () => {
    expect(bookingWindow(policy, '2026-10-26T08:00:00')).toEqual({
      today: '2026-10-26',
      lastDate: '2026-11-09',
      earliest: '2026-10-26T09:00:00',
    })
  })

  it.each([
    ['2026-10-30', 3, '2026-11-02'],
    ['2026-12-31', 1, '2027-01-01'],
    ['2028-02-28', 1, '2028-02-29'],
  ])('adds days across months and years: %s + %i = %s', (date, days, expected) => {
    expect(addIsoDays(date, days)).toBe(expected)
  })
})

describe('parseBookingIdentity refuses an incomplete or malformed identity, naming the field', () => {
  const valid = {
    family: 'Traoré',
    given: 'Awa',
    phone: '+00 20 21 00 01',
    birthDate: '1990-04-12',
    gender: 'female',
  }

  it.each([
    { input: null, field: 'family' },
    { input: 'Traoré', field: 'family' },
    { input: [valid], field: 'family' },
    { input: { ...valid, family: undefined }, field: 'family' },
    { input: { ...valid, family: '   ' }, field: 'family' },
    { input: { ...valid, family: '1Traoré' }, field: 'family' },
    { input: { ...valid, family: 'Traoré1' }, field: 'family' },
    { input: { ...valid, given: 42 }, field: 'given' },
    { input: { ...valid, given: '' }, field: 'given' },
    { input: { ...valid, phone: 112233 }, field: 'phone' },
    { input: { ...valid, phone: '+00 20 21 00 01x' }, field: 'phone' },
    { input: { ...valid, phone: 'x+00 20 21 00 01' }, field: 'phone' },
    { input: { ...valid, birthDate: 19900412 }, field: 'birthDate' },
    { input: { ...valid, birthDate: '1990-4-12' }, field: 'birthDate' },
    { input: { ...valid, gender: 'other' }, field: 'gender' },
    { input: { ...valid, reason: 42 }, field: 'reason' },
    { input: { ...valid, reason: 'x'.repeat(201) }, field: 'reason' },
  ])('refuses $input with the field "$field"', ({ input, field }) => {
    expect(parseBookingIdentity(input)).toEqual({ ok: false, field })
  })

  it.each(['female', 'male', 'unknown'])('accepts the gender %s', (gender) => {
    expect(parseBookingIdentity({ ...valid, gender })).toMatchObject({ ok: true, value: { gender } })
  })

  it('trims every field, and keeps the patient’s words of exactly 200 characters', () => {
    const parsed = parseBookingIdentity({
      family: '  Traoré ',
      given: ' Awa ',
      phone: ' +00 20 21 00 01 ',
      birthDate: ' 1990-04-12 ',
      gender: 'female',
      reason: ` ${'m'.repeat(200)} `,
    })

    expect(parsed).toEqual({
      ok: true,
      value: {
        family: 'Traoré',
        given: 'Awa',
        phone: '+00 20 21 00 01',
        birthDate: '1990-04-12',
        gender: 'female',
        reason: 'm'.repeat(200),
      },
    })
  })

  it('drops the patient’s words left empty instead of keeping an empty string', () => {
    expect(parseBookingIdentity({ ...valid, reason: '   ' })).toEqual({ ok: true, value: valid })
  })
})
