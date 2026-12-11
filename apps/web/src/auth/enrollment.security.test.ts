import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { DEFAULT_SITE_SECURITY } from '@kenelafia/api-contract'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from './enrollment'

let counter = 0
let dbName: string
let rt: AppRuntime

beforeEach(async () => {
  dbName = `test-enroll-security-${counter++}`
  rt = await createRuntime(dbName)
})
afterEach(async () => {
  rt.db.close()
  await Dexie.delete(dbName)
})

describe('enroll — site security baseline', () => {
  it('writes DEFAULT_SITE_SECURITY so a first install starts with MFA on', async () => {
    const { site } = await enroll(rt, {
      siteName: 'CSCOM',
      codePrefix: 'CSK',
      userName: 'Admin',
      username: 'admin-mfa',
      role: 'ItAdmin',
      password: 'SecurePass2024!',
    })
    expect(site.security).toEqual(DEFAULT_SITE_SECURITY)
  })

  it('still honours an explicit recovery-key opt-out', async () => {
    const { site } = await enroll(rt, {
      siteName: 'CSCOM',
      codePrefix: 'CSK',
      userName: 'Admin',
      username: 'admin-norec',
      role: 'ItAdmin',
      password: 'SecurePass2024!',
      recoveryKeyEnabled: false,
    })
    expect(site.security).toEqual({
      ...DEFAULT_SITE_SECURITY,
      recoveryKeyEnabled: false,
    })
  })
})
