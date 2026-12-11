import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import type { FacilityKeyVault, VaultKeyWrap } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import {
  TEST_MAIN_USER,
  bindDeviceToRole,
  openTestPool,
  seedSignedInSite,
  syncAuthHeaders,
} from '../sync/testHelpers.js'

function wrap(tag: string): VaultKeyWrap {
  return {
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 1000, salt: `salt${tag}AAAAAAAAAAAA==` },
    iv: `iv${tag}AAAAAAAAAAAA`,
    wrapped: `wrapped${tag}AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=`,
  }
}

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

/**
 * A facility of its own: a Physician (`TEST_MAIN_USER`, as the sign-in fixture leaves it), an
 * administrator and a nurse, each signed in on a workstation; the key its vault protects.
 */
async function newFacility() {
  const siteId = `test-site-vault-${randomUUID().slice(0, 8)}`
  const boot = await seedSignedInSite(pool, { siteId, deviceId: randomUUID() })
  const a = await bindDeviceToRole(pool, siteId, randomUUID(), randomUUID(), 'ItAdmin')
  const nurseId = randomUUID()
  const n = await bindDeviceToRole(pool, siteId, randomUUID(), nurseId, 'Nurse')
  return {
    keyId: randomUUID(),
    nurseId,
    physician: syncAuthHeaders(boot.token, boot.personSession),
    admin: syncAuthHeaders(a.token, a.personSession),
    nurse: syncAuthHeaders(n.token, n.personSession),
  }
}

async function call(
  headers: Record<string, string>,
  method: 'GET' | 'PUT',
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await createApp(pool).request('/api/v1/facility/key-vault', {
    method,
    headers: { ...headers, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

/** The physician publishes the facility's first vault, holding their own wrap: version 1. */
async function firstVault(facility: Awaited<ReturnType<typeof newFacility>>): Promise<FacilityKeyVault> {
  const first: FacilityKeyVault = { keyId: facility.keyId, perUser: { [TEST_MAIN_USER]: wrap('p') } }
  expect(await call(facility.physician, 'PUT', { vault: first, baseVersion: 0 })).toMatchObject({
    status: 200,
    body: { version: 1 },
  })
  return first
}

describe('facility key vault (PostgreSQL integration)', () => {
  it('has no vault before a first member publishes one, then serves the wraps it was given', async () => {
    const facility = await newFacility()
    expect(await call(facility.physician, 'GET')).toMatchObject({
      status: 404,
      body: { code: 'keyvault.not_found' },
    })

    const first = await firstVault(facility)
    expect(await call(facility.nurse, 'GET')).toEqual({
      status: 200,
      body: { vault: first, version: 1 },
    })
  })

  it('refuses a publication made against a version that has moved since', async () => {
    const facility = await newFacility()
    await firstVault(facility)
    const stale: FacilityKeyVault = { keyId: facility.keyId, perUser: { [TEST_MAIN_USER]: wrap('p2') } }
    expect(await call(facility.physician, 'PUT', { vault: stale, baseVersion: 0 })).toMatchObject({
      status: 409,
      body: { code: 'keyvault.conflict' },
    })
    expect((await call(facility.physician, 'GET')).body.version).toBe(1)
  })

  it('lets a member rewrap the key under their own password, and nobody else’s', async () => {
    const facility = await newFacility()
    await firstVault(facility)
    const own: FacilityKeyVault = { keyId: facility.keyId, perUser: { [TEST_MAIN_USER]: wrap('p3') } }
    expect(await call(facility.physician, 'PUT', { vault: own, baseVersion: 1 })).toMatchObject({
      status: 200,
    })

    const lockOut: FacilityKeyVault = {
      keyId: facility.keyId,
      perUser: { [facility.nurseId]: wrap('n') },
    }
    expect(await call(facility.nurse, 'PUT', { vault: lockOut, baseVersion: 2 })).toMatchObject({
      status: 403,
      body: { code: 'keyvault.forbidden' },
    })
    expect((await call(facility.nurse, 'GET')).body).toEqual({ vault: own, version: 2 })
  })

  it('lets whoever manages accounts add a colleague’s wrap and the recovery wrap', async () => {
    const facility = await newFacility()
    await firstVault(facility)
    const withNurse: FacilityKeyVault = {
      keyId: facility.keyId,
      perUser: { [TEST_MAIN_USER]: wrap('p'), [facility.nurseId]: wrap('n') },
      recovery: wrap('r'),
    }
    expect(await call(facility.admin, 'PUT', { vault: withNurse, baseVersion: 1 })).toEqual({
      status: 200,
      body: { vault: withNurse, version: 2 },
    })
  })

  it('refuses a vault that is not one, and a key that is not this facility’s', async () => {
    const facility = await newFacility()
    await firstVault(facility)
    expect(
      await call(facility.admin, 'PUT', {
        vault: { keyId: facility.keyId, perUser: { x: 'plaintext' } },
        baseVersion: 1,
      }),
    ).toMatchObject({ status: 400 })
    const anotherKey: FacilityKeyVault = {
      keyId: randomUUID(),
      perUser: { [facility.nurseId]: wrap('n') },
    }
    expect(await call(facility.nurse, 'PUT', { vault: anotherKey, baseVersion: 1 })).toMatchObject({
      status: 403,
    })
    // Neither refusal changed the vault.
    expect((await call(facility.nurse, 'GET')).body.version).toBe(1)
  })

  it('never shows one facility the vault of another', async () => {
    const facility = await newFacility()
    await firstVault(facility)
    const outsider = await newFacility()
    expect(await call(outsider.admin, 'GET')).toMatchObject({ status: 404 })
  })
})
