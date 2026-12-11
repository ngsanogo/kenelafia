/**
 * People an account books for (holder + relatives). Identity fields sealed under the account-plane
 * key; every query scopes by personId.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  ACCOUNT_PROFILES_MAX,
  orderProfiles,
  type AccountProfile,
  type AccountProfileInput,
  type ProblemCode,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../config.js'
import { decryptField, encryptField } from '../crypto/payloadCrypto.js'
import { isUniqueViolation, withTransaction } from '../db/db.js'
import { ECOSYSTEM_CRYPTO_SITE } from './mfa.js'

type Fail = { ok: false; code: ProblemCode }

/** What the envelope holds: the profile without its id and its relation, which stay clear. */
type SealedIdentity = Omit<AccountProfileInput, 'relationship'>

interface ProfileRow {
  id: string
  relationship: AccountProfile['relationship']
  identity_enc: string
}

function seal(input: AccountProfileInput): string {
  const identity: SealedIdentity = {
    family: input.family,
    given: input.given,
    ...(input.birthDate ? { birthDate: input.birthDate } : {}),
    ...(input.gender ? { gender: input.gender } : {}),
    ...(input.phone ? { phone: input.phone } : {}),
  }
  const sealed = encryptField(requirePayloadKeyring(), ECOSYSTEM_CRYPTO_SITE, JSON.stringify(identity))
  if (!sealed) throw new Error('an account profile sealed to nothing')
  return sealed
}

function unseal(row: ProfileRow): AccountProfile {
  const clear = decryptField(requirePayloadKeyring(), ECOSYSTEM_CRYPTO_SITE, row.identity_enc)
  if (!clear) throw new Error('an account profile opened to nothing')
  return { id: row.id, relationship: row.relationship, ...(JSON.parse(clear) as SealedIdentity) }
}

/** The account's people: the holder first, then the relatives as they were added. */
export async function listProfiles(pool: pg.Pool, personId: string): Promise<AccountProfile[]> {
  const { rows } = await pool.query<ProfileRow>(
    `SELECT id::text AS id, relationship, identity_enc FROM person_profiles
      WHERE person_id = $1 ORDER BY created_at, id`,
    [personId],
  )
  return orderProfiles(rows.map(unseal))
}

export async function createProfile(
  pool: pg.Pool,
  personId: string,
  input: AccountProfileInput,
): Promise<{ ok: true; profile: AccountProfile } | Fail> {
  return withTransaction(pool, async (client) => {
    // One account's additions in turn: two tabs cannot both add the last place.
    const person = await client.query(`SELECT 1 FROM persons WHERE id = $1 FOR UPDATE`, [personId])
    if (person.rowCount === 0) return { ok: false, code: 'ecosystem.unknown_account' }
    const { rows } = await client.query<{ n: number; holder: boolean | null }>(
      `SELECT count(*)::int AS n, bool_or(relationship = 'self') AS holder
         FROM person_profiles WHERE person_id = $1`,
      [personId],
    )
    if (input.relationship === 'self' && rows[0]?.holder)
      return { ok: false, code: 'ecosystem.profile_exists' }
    if ((rows[0]?.n ?? 0) >= ACCOUNT_PROFILES_MAX) return { ok: false, code: 'ecosystem.profiles_full' }
    const id = randomUUID()
    await client.query(
      `INSERT INTO person_profiles (id, person_id, relationship, identity_enc) VALUES ($1, $2, $3, $4)`,
      [id, personId, input.relationship, seal(input)],
    )
    return { ok: true, profile: { id, ...input } }
  })
}

/** Replace one of the account's people; a second holder is refused. */
export async function updateProfile(
  pool: pg.Pool,
  personId: string,
  profileId: string,
  input: AccountProfileInput,
): Promise<{ ok: true; profile: AccountProfile } | Fail> {
  try {
    const { rowCount } = await pool.query(
      `UPDATE person_profiles SET relationship = $3, identity_enc = $4, updated_at = now()
        WHERE person_id = $1 AND id = $2`,
      [personId, profileId, input.relationship, seal(input)],
    )
    if (rowCount === 0) return { ok: false, code: 'ecosystem.profile_not_found' }
    return { ok: true, profile: { id: profileId, ...input } }
  } catch (err) {
    if (isUniqueViolation(err, 'person_profiles_one_self')) {
      return { ok: false, code: 'ecosystem.profile_exists' }
    }
    throw err
  }
}

/** Remove one of the account's people; the appointments booked for them stay, under no name. */
export async function deleteProfile(
  pool: pg.Pool,
  personId: string,
  profileId: string,
): Promise<{ ok: true } | Fail> {
  const { rowCount } = await pool.query(`DELETE FROM person_profiles WHERE person_id = $1 AND id = $2`, [
    personId,
    profileId,
  ])
  return rowCount === 0 ? { ok: false, code: 'ecosystem.profile_not_found' } : { ok: true }
}

/** Whether a profile is this person's: a booking may name only its own account's people. */
export async function ownsProfile(pool: pg.Pool, personId: string, profileId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `SELECT 1 FROM person_profiles WHERE person_id = $1 AND id = $2`,
    [personId, profileId],
  )
  return (rowCount ?? 0) > 0
}

/** The name each relative's appointments show in the account, by profile id. The holder has none. */
export async function relativeNames(pool: pg.Pool, personId: string): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  for (const profile of await listProfiles(pool, personId)) {
    if (profile.relationship !== 'self') names.set(profile.id, `${profile.given} ${profile.family}`)
  }
  return names
}
