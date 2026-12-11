/**
 * People an account books for (holder + relatives). Booking details only — never opens a chart;
 * access to a relative's record is the desk's decision, not the account's.
 */
import { isIsoDate } from './bookingSlots.js'
import { isDialString, isPersonName, type BookingGender } from './onlineBooking.js'

export const PROFILE_RELATIONSHIPS = ['self', 'child', 'parent', 'partner', 'other'] as const
export type ProfileRelationship = (typeof PROFILE_RELATIONSHIPS)[number]

export const ACCOUNT_PROFILES_MAX = 10

export interface AccountProfileInput {
  relationship: ProfileRelationship
  family: string
  given: string
  /** Required for a relative: a child's chart is told from a sibling's by it. */
  birthDate?: string
  gender?: BookingGender
  /** The holder's number, which receives the messages; a relative's visit uses the holder's. */
  phone?: string
}

export interface AccountProfile extends AccountProfileInput {
  id: string
}

/** `GET /ecosystem/profiles`: the holder first, then the relatives in the order they were added. */
export interface AccountProfilesResponse {
  profiles: AccountProfile[]
}

export type AccountProfileError = 'relationship' | 'family' | 'given' | 'birthDate' | 'gender' | 'phone'

function isRelationship(value: unknown): value is ProfileRelationship {
  return typeof value === 'string' && (PROFILE_RELATIONSHIPS as readonly string[]).includes(value)
}

/**
 * Strict read of a profile body. The holder gives a number and no relation; a relative gives a
 * birth date and no number of their own. An empty optional field is absent.
 */
export function parseAccountProfile(
  raw: unknown,
): { ok: true; value: AccountProfileInput } | { ok: false; field: AccountProfileError } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, field: 'relationship' }
  const body = raw as Record<string, unknown>
  if (!isRelationship(body.relationship)) return { ok: false, field: 'relationship' }
  const self = body.relationship === 'self'
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  const family = text(body.family)
  const given = text(body.given)
  const birthDate = text(body.birthDate)
  const phone = text(body.phone)
  // An optional answer given with the wrong type is an error, not an answer left out.
  const mistyped = (value: unknown) => value !== undefined && typeof value !== 'string'

  if (!isPersonName(family)) return { ok: false, field: 'family' }
  if (!isPersonName(given)) return { ok: false, field: 'given' }
  if (mistyped(body.birthDate) || (birthDate && !isIsoDate(birthDate)) || (!self && !birthDate)) {
    return { ok: false, field: 'birthDate' }
  }
  const gender = body.gender
  if (gender !== undefined && gender !== 'female' && gender !== 'male' && gender !== 'unknown') {
    return { ok: false, field: 'gender' }
  }
  if (mistyped(body.phone) || (self ? !isDialString(phone) : phone !== '')) {
    return { ok: false, field: 'phone' }
  }
  return {
    ok: true,
    value: {
      relationship: body.relationship,
      family,
      given,
      ...(birthDate ? { birthDate } : {}),
      ...(gender ? { gender } : {}),
      ...(self ? { phone } : {}),
    },
  }
}

/** The holder first, then relatives in the order they were added. */
export function orderProfiles<T extends { relationship: ProfileRelationship }>(
  profiles: readonly T[],
): T[] {
  return [
    ...profiles.filter((p) => p.relationship === 'self'),
    ...profiles.filter((p) => p.relationship !== 'self'),
  ]
}
