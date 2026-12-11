// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { attestedRole, rememberAttestedRole, resolveSessionAccess } from './attestedRole'
import { enroll } from './enrollment'
import { login, reloadSessionPolicy, sessionCan } from './session'
import { permissionsFor } from '@kenelafia/api-contract'

/** Pins: a role that arrives by pull cannot widen a session (see `attestedRole.ts` for why). */

describe('resolveSessionAccess — never more than either source allows', () => {
  it('keeps the local role when the server never attested one (demo / e2e bundles)', () => {
    expect(resolveSessionAccess('ItAdmin', undefined)).toEqual({ role: 'ItAdmin', revoke: [] })
  })

  it('keeps the local role when it narrows the attested one (a demotion applies at once)', () => {
    expect(resolveSessionAccess('Nurse', 'ItAdmin')).toEqual({ role: 'Nurse', revoke: [] })
  })

  it('holds a pulled promotion to the attested role', () => {
    expect(resolveSessionAccess('ItAdmin', 'Nurse')).toEqual({ role: 'Nurse', revoke: [] })
  })

  it('takes the intersection when the two roles are incomparable', () => {
    // The front desk tills (billing:manage), the nurse does not; the nurse reads charts, the desk not.
    const { role, revoke } = resolveSessionAccess('MedicalSecretary', 'Nurse')
    expect(role).toBe('Nurse')
    const effective = permissionsFor(role).filter((p) => !revoke.includes(p))
    expect(effective.sort()).toEqual([
      'appointment:write',
      'billing:read',
      'patient:read',
      'patient:write',
    ])
  })
})

describe('attested role storage', () => {
  afterEach(() => localStorage.clear())

  it('is kept per facility and per person, and an unknown role code is not kept', () => {
    rememberAttestedRole('site-a', 'u1', 'Nurse')
    rememberAttestedRole('site-a', 'u2', 'NotARole')
    expect(attestedRole('site-a', 'u1')).toBe('Nurse')
    expect(attestedRole('site-b', 'u1')).toBeUndefined()
    expect(attestedRole('site-a', 'u2')).toBeUndefined()
  })

  it('is named so that a revoked workstation erases it with the facility', () => {
    rememberAttestedRole('site-a', 'u1', 'Nurse')
    expect(
      Object.keys(localStorage).some((k) => k.startsWith('kenelafia.') && k.endsWith('.site-a')),
    ).toBe(true)
  })
})

describe('a session over a row whose role a pull widened', () => {
  const PASSWORD = 'SecurePass2024!'
  let counter = 0
  let dbName: string
  let rt: AppRuntime

  beforeEach(async () => {
    dbName = `test-attested-role-${counter++}`
    rt = await createRuntime(dbName)
  })
  afterEach(async () => {
    localStorage.clear()
    rt.db.close()
    await Dexie.delete(dbName)
  })

  async function nurseWhoseRowSaysItAdmin() {
    const { site, user } = await enroll(rt, {
      siteName: 'Cabinet',
      codePrefix: 'CAB',
      userName: 'Awa',
      username: 'awa',
      role: 'Nurse',
      password: PASSWORD,
    })
    rememberAttestedRole(site.siteId, user.id, 'Nurse')
    // What a pull does: the replicated row now says ItAdmin.
    await rt.db.users.update(user.id, { role: 'ItAdmin' })
    return { site, user }
  }

  it('signs in under the attested role, not the pulled one', async () => {
    const { site } = await nurseWhoseRowSaysItAdmin()
    const session = (await login(rt, site, 'awa', PASSWORD))!
    expect(session.user.role).toBe('Nurse')
    expect(session.ctx.role).toBe('Nurse')
    expect(sessionCan(session, 'user:manage')).toBe(false)
    expect(sessionCan(session, 'data:import')).toBe(false)
  })

  it('keeps the cap when the session refreshes after a sync', async () => {
    const { site, user } = await nurseWhoseRowSaysItAdmin()
    await rt.db.users.update(user.id, { role: 'Nurse' })
    const session = (await login(rt, site, 'awa', PASSWORD))!
    await rt.db.users.update(user.id, { role: 'ItAdmin' })
    const { session: next } = await reloadSessionPolicy(rt, session)
    expect(next.user.role).toBe('Nurse')
    expect(sessionCan(next, 'admin:sync')).toBe(false)
  })

  it('applies a demotion that arrived by pull at the next refresh', async () => {
    const { site, user } = await nurseWhoseRowSaysItAdmin()
    rememberAttestedRole(site.siteId, user.id, 'ItAdmin')
    await rt.db.users.update(user.id, { role: 'ItAdmin' })
    const session = (await login(rt, site, 'awa', PASSWORD))!
    expect(session.user.role).toBe('ItAdmin')
    await rt.db.users.update(user.id, { role: 'Nurse' })
    const { session: next, changed } = await reloadSessionPolicy(rt, session)
    expect(changed).toBe(true)
    expect(next.user.role).toBe('Nurse')
    expect(next.ctx.role).toBe('Nurse')
  })
})
