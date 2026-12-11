// @vitest-environment jsdom
/**
 * After a sync, two User rows can share one login: a passwordless pull twin and the local account
 * that holds the hash. Sign-in must unlock the latter.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from './enrollment'
import { addUser } from './userManagement'
import { authenticate, findUserByUsername, login } from './session'
import { hashPassword } from '@kenelafia/api-contract'
import { SIGN_IN_SCOPE } from './readGuard'

let counter = 0
let dbName: string
let rt: AppRuntime

beforeEach(async () => {
  dbName = `test-session-collision-${counter++}`
  rt = await createRuntime(dbName)
  rt.readGuard.set(SIGN_IN_SCOPE)
})
afterEach(async () => {
  rt.db.close()
  await Dexie.delete(dbName)
})

describe('findUserByUsername after a sync collision', () => {
  it('prefers the row that holds a password over a passwordless twin with a smaller id', async () => {
    const { site, user: admin } = await enroll(rt, {
      siteName: 'CSCOM',
      codePrefix: 'CSK',
      userName: 'Admin',
      username: 'admin',
      role: 'ItAdmin',
      password: 'SecurePass2024!',
    })
    const session = (await login(rt, site, 'admin', 'SecurePass2024!'))!
    rt.readGuard.set({
      kind: 'session',
      ctx: { role: session.user.role, permissionOverrides: session.permissionOverrides },
    })
    rt.keyProvider.setDek(session.dek)

    const created = await addUser(rt, session, 'SecurePass2024!', {
      name: 'Secrétaire',
      username: 'secretaire',
      role: 'MedicalSecretary',
      password: 'SecurePass2024!',
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    // A pull-shaped twin: smaller id, same login, no local password — wins a naive Array.find.
    const ghostId = '00000000-0000-4000-8000-000000000001'
    // Shape-incomplete on purpose: a pull twin that only carries the login fields.
    await rt.db.users.put({
      id: ghostId,
      kind: 'User',
      name: 'Secrétaire ghost',
      username: 'secretaire',
      role: 'MedicalSecretary',
      siteId: site.siteId,
      version: 1,
      updatedAtHlc: '0',
      updatedAt: new Date().toISOString(),
      del: 0,
    } as never)

    rt.readGuard.set(SIGN_IN_SCOPE)
    const picked = await findUserByUsername(rt, 'secretaire')
    expect(picked?.id).toBe(created.user.id)
    expect(picked?.passwordHash).toBeTruthy()

    const auth = await authenticate(rt, site, 'secretaire', 'SecurePass2024!')
    expect(auth?.session.user.id).toBe(created.user.id)

    // Sabotage: without the preference, the ghost would win and refuse.
    const naive = (await rt.repos.users.listActive())
      .filter((u) => u.username?.toLowerCase() === 'secretaire')
      .sort((a, b) => a.id.localeCompare(b.id))[0]
    expect(naive.id).toBe(ghostId)
    expect(naive.passwordHash).toBeUndefined()
    expect(await hashPassword('SecurePass2024!')).toBeTruthy()
    expect(admin.id).not.toBe(ghostId)
  })
})
