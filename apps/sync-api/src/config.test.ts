import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readSecretEnv } from './crypto/secretEnv.js'
import {
  backupMaxAgeSeconds,
  diskMinFreeRatio,
  readListenPort,
  rateLimitInstances,
  rateLimitScope,
  requireRateLimitTopology,
} from './config.js'
import {
  ACCESS_AUDIT_RETENTION_DAYS_DEFAULT,
  ACCESS_AUDIT_RETENTION_FLOOR_DAYS,
  accessAuditRetentionDays,
} from './audit/accessAuditPurge.js'

describe('readSecretEnv — env or Docker/K8s file secret (m-6 / M-1)', () => {
  const created: string[] = []
  afterEach(() => {
    delete process.env.KL_TEST_SECRET
    delete process.env.KL_TEST_SECRET_FILE
    for (const d of created.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('reads the inline env value (trimmed) when no _FILE ref is set', () => {
    process.env.KL_TEST_SECRET = '  inline-value  '
    expect(readSecretEnv('KL_TEST_SECRET')).toBe('inline-value')
  })

  it('prefers the _FILE reference over the inline value, keeping the secret out of env', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kl-secret-'))
    created.push(dir)
    const file = join(dir, 'secret')
    writeFileSync(file, 'from-file\n')
    process.env.KL_TEST_SECRET = 'inline-value'
    process.env.KL_TEST_SECRET_FILE = file
    expect(readSecretEnv('KL_TEST_SECRET')).toBe('from-file')
  })

  it('throws when _FILE points at an unreadable path (fail loud, never a silent fallback)', () => {
    process.env.KL_TEST_SECRET = 'inline-value'
    process.env.KL_TEST_SECRET_FILE = '/nonexistent/kenelafia/secret'
    expect(() => readSecretEnv('KL_TEST_SECRET')).toThrow(/could not be read/)
  })

  it('returns undefined when neither form is set', () => {
    expect(readSecretEnv('KL_TEST_SECRET')).toBeUndefined()
  })
})

describe('requireTokenPepper — no enroll-secret fallback', () => {
  const prevPepper = process.env.SYNC_TOKEN_PEPPER
  const prevEnroll = process.env.SYNC_ENROLL_SECRET
  const prevPayload = process.env.SYNC_PAYLOAD_SECRET

  afterEach(() => {
    if (prevPepper === undefined) delete process.env.SYNC_TOKEN_PEPPER
    else process.env.SYNC_TOKEN_PEPPER = prevPepper
    if (prevEnroll === undefined) delete process.env.SYNC_ENROLL_SECRET
    else process.env.SYNC_ENROLL_SECRET = prevEnroll
    if (prevPayload === undefined) delete process.env.SYNC_PAYLOAD_SECRET
    else process.env.SYNC_PAYLOAD_SECRET = prevPayload
  })

  it('returns the dedicated pepper when set', async () => {
    const { requireTokenPepper } = await import('./config.js')
    process.env.SYNC_TOKEN_PEPPER = 'dedicated-pepper-32-characters-long!'
    process.env.SYNC_ENROLL_SECRET = 'enroll-secret-32-characters-long!!!!'
    process.env.SYNC_PAYLOAD_SECRET = 'payload-secret-at-least-32-chars!!'
    expect(requireTokenPepper()).toBe('dedicated-pepper-32-characters-long!')
  })

  it('refuses to fall back to the enroll secret', async () => {
    const { requireTokenPepper } = await import('./config.js')
    delete process.env.SYNC_TOKEN_PEPPER
    process.env.SYNC_ENROLL_SECRET = 'enroll-secret-32-characters-long!!!!'
    process.env.SYNC_PAYLOAD_SECRET = 'payload-secret-at-least-32-chars!!'
    expect(() => requireTokenPepper()).toThrow(/SYNC_TOKEN_PEPPER/)
  })
})

describe('enrollment secret — the development door only, compared in constant time', () => {
  const names = [
    'SYNC_ENROLL_SECRET',
    'SYNC_EXPOSE_DEV_ENROLL_SECRET',
    'NODE_ENV',
    'METRICS_ENABLED',
    'METRICS_TOKEN',
  ] as const
  const previous = new Map(names.map((n) => [n, process.env[n]]))
  const SECRET = 'enroll-secret-32-characters-long!!!!'

  afterEach(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  it('production boots without the secret and never honours it, even with the flag', async () => {
    const { isLegacyEnrollSecret, requireEnrollConfig } = await import('./config.js')
    process.env.NODE_ENV = 'production'
    process.env.SYNC_EXPOSE_DEV_ENROLL_SECRET = 'true'
    delete process.env.SYNC_ENROLL_SECRET
    expect(() => requireEnrollConfig()).not.toThrow()
    process.env.SYNC_ENROLL_SECRET = SECRET
    expect(isLegacyEnrollSecret(SECRET)).toBe(false)
  })

  it('the flag outside production requires the secret at boot (fail-closed)', async () => {
    const { requireEnrollConfig } = await import('./config.js')
    process.env.NODE_ENV = 'development'
    process.env.SYNC_EXPOSE_DEV_ENROLL_SECRET = 'true'
    delete process.env.SYNC_ENROLL_SECRET
    expect(() => requireEnrollConfig()).toThrow(/SYNC_ENROLL_SECRET/)
    process.env.SYNC_ENROLL_SECRET = SECRET
    expect(() => requireEnrollConfig()).not.toThrow()
  })

  it('matches only the exact secret, whatever the length presented', async () => {
    const { isLegacyEnrollSecret, requireLegacyEnrollSecret } = await import('./config.js')
    process.env.NODE_ENV = 'development'
    process.env.SYNC_EXPOSE_DEV_ENROLL_SECRET = 'true'
    process.env.SYNC_ENROLL_SECRET = SECRET
    expect(isLegacyEnrollSecret(SECRET)).toBe(true)
    // Digests keep every wrong length a plain `false`; raw `timingSafeEqual` would throw on mismatch.
    for (const wrong of [SECRET.slice(0, -1), `${SECRET}!`, '', undefined]) {
      expect(isLegacyEnrollSecret(wrong)).toBe(false)
    }
    expect(requireLegacyEnrollSecret()).toBe(SECRET)
    delete process.env.SYNC_EXPOSE_DEV_ENROLL_SECRET
    expect(isLegacyEnrollSecret(SECRET)).toBe(false)
    expect(() => requireLegacyEnrollSecret()).toThrow(/disabled/)
  })
})

describe('numeric knobs — an empty value is "unset", never zero', () => {
  /**
   * Compose passes unset `${VAR:-}` as `""`; `Number('')` is `0`. Access-audit retention is a
   * privacy ceiling with a default and a DB floor — not a destructive window (those refuse blank).
   */
  const RETENTION_VARS = ['ACCESS_AUDIT_RETENTION_DAYS'] as const
  const previous = new Map(RETENTION_VARS.map((n) => [n, process.env[n]]))

  afterEach(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  it.each(['', '   ', 'not-a-number', '-1'])(
    'ACCESS_AUDIT_RETENTION_DAYS=%j falls back to the 2-year default, not to the 90-day floor',
    (bad) => {
      process.env.ACCESS_AUDIT_RETENTION_DAYS = bad
      expect(accessAuditRetentionDays()).toBe(ACCESS_AUDIT_RETENTION_DAYS_DEFAULT)
    },
  )

  it('ACCESS_AUDIT_RETENTION_DAYS below the floor is clamped up, never down', () => {
    process.env.ACCESS_AUDIT_RETENTION_DAYS = '10'
    expect(accessAuditRetentionDays()).toBe(ACCESS_AUDIT_RETENTION_FLOOR_DAYS)
  })
})

describe('backupMaxAgeSeconds / diskMinFreeRatio / readListenPort — blank default, invalid refuse', () => {
  const knobs = ['BACKUP_MAX_AGE_SECONDS', 'DISK_MIN_FREE_RATIO', 'PORT'] as const
  const previous = new Map(knobs.map((n) => [n, process.env[n]]))

  afterEach(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  it.each(['', '   ', undefined])('BACKUP_MAX_AGE_SECONDS unset/blank → 48h default (%j)', (blank) => {
    if (blank === undefined) delete process.env.BACKUP_MAX_AGE_SECONDS
    else process.env.BACKUP_MAX_AGE_SECONDS = blank
    expect(backupMaxAgeSeconds()).toBe(48 * 60 * 60)
  })

  it('BACKUP_MAX_AGE_SECONDS refuses a non-positive or non-numeric value', () => {
    process.env.BACKUP_MAX_AGE_SECONDS = 'nope'
    expect(() => backupMaxAgeSeconds()).toThrow(/BACKUP_MAX_AGE_SECONDS/)
    process.env.BACKUP_MAX_AGE_SECONDS = '0'
    expect(() => backupMaxAgeSeconds()).toThrow(/BACKUP_MAX_AGE_SECONDS/)
  })

  it.each(['', '   ', undefined])('DISK_MIN_FREE_RATIO unset/blank → 0.05 default (%j)', (blank) => {
    if (blank === undefined) delete process.env.DISK_MIN_FREE_RATIO
    else process.env.DISK_MIN_FREE_RATIO = blank
    expect(diskMinFreeRatio()).toBe(0.05)
  })

  it('DISK_MIN_FREE_RATIO refuses out-of-range values', () => {
    process.env.DISK_MIN_FREE_RATIO = '1.5'
    expect(() => diskMinFreeRatio()).toThrow(/DISK_MIN_FREE_RATIO/)
    process.env.DISK_MIN_FREE_RATIO = '0'
    expect(() => diskMinFreeRatio()).toThrow(/DISK_MIN_FREE_RATIO/)
  })

  it('readListenPort defaults to 3000 and refuses invalid ports', () => {
    delete process.env.PORT
    expect(readListenPort()).toBe(3000)
    process.env.PORT = '0'
    expect(() => readListenPort()).toThrow(/PORT/)
    process.env.PORT = 'abc'
    expect(() => readListenPort()).toThrow(/PORT/)
    process.env.PORT = '8080'
    expect(readListenPort()).toBe(8080)
  })
})

/**
 * Multi-replica with `RATE_LIMIT_SCOPE=process` would multiply every per-IP budget; single-instance
 * must still boot, or operators remove the check.
 */
describe('requireRateLimitTopology — a degraded limiter must know it is degraded', () => {
  afterEach(() => {
    delete process.env.RATE_LIMIT_INSTANCES
    delete process.env.RATE_LIMIT_SCOPE
  })

  it('accepts the default: nothing declared, one instance, counters ARE the control', () => {
    expect(() => requireRateLimitTopology()).not.toThrow()
    expect(rateLimitInstances()).toBe(1)
    expect(rateLimitScope()).toBe('process')
  })

  it('accepts an explicit single instance', () => {
    process.env.RATE_LIMIT_INSTANCES = '1'
    process.env.RATE_LIMIT_SCOPE = 'process'
    expect(() => requireRateLimitTopology()).not.toThrow()
  })

  it('accepts several instances once an edge control is named', () => {
    process.env.RATE_LIMIT_INSTANCES = '2'
    process.env.RATE_LIMIT_SCOPE = 'edge'
    expect(() => requireRateLimitTopology()).not.toThrow()
  })

  it('REFUSES several instances while the process still claims to be the control', () => {
    process.env.RATE_LIMIT_INSTANCES = '2'
    expect(() => requireRateLimitTopology()).toThrow(/multiplied by nothing|RATE_LIMIT_SCOPE=process/)
  })

  it('refuses a typo instead of reading it as the default it was moving away from', () => {
    // `shared` must not silently mean `process` — the operator would think they had opted in.
    process.env.RATE_LIMIT_SCOPE = 'shared'
    expect(() => rateLimitScope()).toThrow(/must be 'process' or 'edge'/)
  })

  it('refuses a non-integer or zero instance count rather than reading it as one', () => {
    process.env.RATE_LIMIT_INSTANCES = 'two'
    expect(() => rateLimitInstances()).toThrow(/integer ≥ 1/)
    process.env.RATE_LIMIT_INSTANCES = '0'
    expect(() => rateLimitInstances()).toThrow(/integer ≥ 1/)
  })

  it('reads a blank value as unset — Compose passes an unset ${VAR:-} through as an empty string', () => {
    process.env.RATE_LIMIT_INSTANCES = ''
    process.env.RATE_LIMIT_SCOPE = ''
    expect(rateLimitInstances()).toBe(1)
    expect(rateLimitScope()).toBe('process')
    expect(() => requireRateLimitTopology()).not.toThrow()
  })
})
