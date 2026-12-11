import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, ensureDevice, loadSite, loadVault, type AppRuntime } from '@/app/runtime'
import { openChangeLogPatch } from '@/repo/auditSeal'
import { openRecord, sealRecord, unlockDekBytes } from '@/core/keyvault'
import { enroll, AlreadyEnrolledError } from './enrollment'
import { listActiveUsers, login } from './session'
import { onTelemetryEvent, type TelemetryEvent } from '@/core/observability'

let counter = 0
let dbName: string
let rt: AppRuntime

beforeEach(async () => {
  dbName = `test-auth-${counter++}`
  rt = await createRuntime(dbName)
})
afterEach(async () => {
  rt.db.close()
  await Dexie.delete(dbName)
})

const input = {
  siteName: 'CSCOM Test',
  codePrefix: 'csk!23', // will be sanitized → CSK
  userName: 'Dr. Awa Traoré',
  username: 'dtraore',
  role: 'Physician' as const,
  password: 'SecurePass2024!',
}

describe('Runtime & workstation identity', () => {
  it('generates a stable and idempotent deviceId', async () => {
    const again = await ensureDevice(rt.db)
    expect(again.deviceId).toBe(rt.device.deviceId)
    expect(rt.device.deviceId).toMatch(/^[0-9a-f-]{36}$/)
  })
})

describe('Enrollment', () => {
  it('creates the site AND the first caregiver (sanitized) atomically', async () => {
    const { site, user } = await enroll(rt, input)
    expect(site.codePrefix).toBe('CSK')
    expect(site.enrolledBy).toBe(user.id)

    const loaded = await loadSite(rt.db)
    expect(loaded?.siteId).toBe(site.siteId)

    const users = await listActiveUsers(rt)
    expect(users).toHaveLength(1)
    expect(users[0].name).toBe('Dr. Awa Traoré')

    const log = await rt.db.changeLog.where('entityType').equals('User').toArray()
    expect(log).toHaveLength(1)
    expect(log[0].op).toBe('create')

    // The password hash is stored in the entity but never in the sync outbox.
    const stored = await rt.db.users.get(user.id)
    expect(stored?.passwordHash?.hash).toBeTruthy() // present at rest (verifyPassword depends on it)
    const patch = await openChangeLogPatch(undefined, log[0])
    expect(patch).not.toHaveProperty('passwordHash') // salt+hash absent from the log pushed in sync
    expect(JSON.stringify(patch)).not.toContain(stored?.passwordHash?.hash)
  })

  it('refuses a second enrollment (AlreadyEnrolledError)', async () => {
    await enroll(rt, input)
    await expect(enroll(rt, input)).rejects.toBeInstanceOf(AlreadyEnrolledError)
    expect(await listActiveUsers(rt)).toHaveLength(1)
  })

  it('emits the enrollment.completed funnel counter once, and only after the commit (#306)', async () => {
    const events: TelemetryEvent[] = []
    const off = onTelemetryEvent((e) => events.push(e))
    try {
      await enroll(rt, input)
      // Emitted after the commit, so a rolled-back enrolment is never counted as completed.
      await expect(enroll(rt, input)).rejects.toBeInstanceOf(AlreadyEnrolledError)
    } finally {
      off()
    }
    expect(events.filter((e) => e.code === 'enrollment.completed')).toHaveLength(1)
  })

  it('creates a recovery key BY DEFAULT (anti-lockout)', async () => {
    const { user, recoveryKey } = await enroll(rt, input)
    expect(recoveryKey).toBeDefined()
    const vault = await loadVault(rt.db)
    expect(vault?.data.perUser[user.id]).toBeTruthy()
    expect(vault?.data.recovery).toBeDefined()
  })

  it('omits the recovery key only when it is EXPLICITLY disabled', async () => {
    const { user, recoveryKey } = await enroll(rt, { ...input, recoveryKeyEnabled: false })
    expect(recoveryKey).toBeUndefined()
    const vault = await loadVault(rt.db)
    expect(vault?.data.perUser[user.id]).toBeTruthy()
    expect(vault?.data.recovery).toBeUndefined()
  })

  it('creates the key vault with recovery key when explicitly enabled', async () => {
    const { user, recoveryKey } = await enroll(rt, { ...input, recoveryKeyEnabled: true })
    // Key displayed once: grouped Crockford base32 format.
    expect(recoveryKey).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4})+$/)

    // The vault never contains the DEK in clear, only wrapped.
    const vault = await loadVault(rt.db)
    expect(vault?.data.perUser[user.id]).toBeTruthy()
    expect(vault?.data.recovery).toBeTruthy()

    const viaPassword = await unlockDekBytes(vault!.data, user.id, input.password)
    expect(recoveryKey).toBeDefined()
    const viaRecovery = await unlockDekBytes(vault!.data, user.id, recoveryKey!)
    expect(viaPassword).not.toBeNull()
    expect(viaRecovery).toEqual(viaPassword)
  })
})

describe('password login', () => {
  it('accepts the correct password and builds a coherent write context', async () => {
    const { site, user } = await enroll(rt, input)
    const session = await login(rt, site, user.username, 'SecurePass2024!')
    expect(session).not.toBeNull()
    expect(session?.ctx).toEqual({
      siteId: site.siteId,
      deviceId: rt.device.deviceId,
      userId: user.id,
      // The name a clinician's documents are sealed under, without reading account rows.
      userName: user.name,
      role: user.role,
    })
  })

  it('rejects a wrong password and an unknown user', async () => {
    const { site, user } = await enroll(rt, input)
    expect(await login(rt, site, user.username, 'WrongPass99')).toBeNull()
    expect(await login(rt, site, 'inconnu', 'SecurePass2024!')).toBeNull()
  })

  it('unlocks the DEK in session: it can seal AND open a record', async () => {
    const { site, user } = await enroll(rt, input)
    const session = await login(rt, site, user.username, 'SecurePass2024!')
    expect(session?.dek).toBeDefined()

    const blob = await sealRecord(session!.dek!, 'Patient', 'p1', { family: 'Traoré' })
    expect(await openRecord(session!.dek!, 'Patient', 'p1', blob)).toEqual({ family: 'Traoré' })
  })
})
