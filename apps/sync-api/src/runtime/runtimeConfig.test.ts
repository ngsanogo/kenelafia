import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  COMMITTED_SECRET_VALUES,
  demoSecretsAccepted,
  parsePayloadKeyring,
  refusePublicSecret,
  resolveBootSecrets,
  resolveLegacyEnrollSecret,
  resolveMetricsBoot,
  resolvePayloadKeyringBoot,
  skipMigrationsOnBoot,
} from './runtimeConfig.js'
import { ensurePlatformOperator } from '../platform/bootstrap.js'

describe('runtimeConfig — Zod boot secrets', () => {
  const keys = [
    'SYNC_ENROLL_SECRET',
    'SYNC_ENROLL_SECRET_FILE',
    'SYNC_TOKEN_PEPPER',
    'SYNC_PAYLOAD_SECRET',
    'SYNC_IDENTITY_SECRET',
    'PERSON_SESSION_SECRET',
  ] as const
  const prev: Record<string, string | undefined> = {}

  afterEach(() => {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k]
      else process.env[k] = prev[k]
    }
    delete process.env.METRICS_ENABLED
    delete process.env.METRICS_TOKEN
    delete process.env.METRICS_TOKEN_FILE
    delete process.env.SKIP_MIGRATIONS
  })

  function snapshotEnv(): void {
    for (const k of keys) prev[k] = process.env[k]
  }

  /** Every boot secret at exactly the floor — the shortest input that must still be accepted. */
  const AT_FLOOR: Readonly<Record<string, string>> = {
    SYNC_TOKEN_PEPPER: 'token-pepper-32-characters-long!!!!!',
    SYNC_PAYLOAD_SECRET: 'payload-secret-32-characters-long!!!',
    SYNC_IDENTITY_SECRET: 'identity-secret-32-characters-long!!',
    PERSON_SESSION_SECRET: 'person-session-secret-32-chars!!!!!!',
  }

  it('accepts valid secrets', () => {
    snapshotEnv()
    for (const [k, v] of Object.entries(AT_FLOOR)) process.env[k] = v
    const a = resolveBootSecrets()
    expect(a.SYNC_TOKEN_PEPPER).toBe(AT_FLOOR.SYNC_TOKEN_PEPPER)
    expect(a.PERSON_SESSION_SECRET).toBe(AT_FLOOR.PERSON_SESSION_SECRET)
  })

  /**
   * Production enrolls with an installation key and never reads the shared secret, so a
   * deployment that does not set it must still boot. Where it IS required (the development door),
   * `resolveLegacyEnrollSecret` holds it to the same floor.
   */
  it('boots without SYNC_ENROLL_SECRET — no production door reads it', () => {
    snapshotEnv()
    for (const [k, v] of Object.entries(AT_FLOOR)) process.env[k] = v
    delete process.env.SYNC_ENROLL_SECRET
    expect(() => resolveBootSecrets()).not.toThrow()
  })

  it('holds the development enrollment secret to the boot floor', () => {
    snapshotEnv()
    delete process.env.SYNC_ENROLL_SECRET
    expect(() => resolveLegacyEnrollSecret()).toThrow(/SYNC_ENROLL_SECRET/)
    process.env.SYNC_ENROLL_SECRET = 'x'.repeat(31)
    expect(() => resolveLegacyEnrollSecret()).toThrow(/32 characters/)
    process.env.SYNC_ENROLL_SECRET = 'enroll-secret-32-characters-long!!!!'
    expect(resolveLegacyEnrollSecret()).toBe('enroll-secret-32-characters-long!!!!')
  })

  /**
   * Pins one floor for all four secrets, checked per secret rather than once: a schema where
   * three fields share a constant and the fourth quietly does not would pass a single assertion.
   */
  for (const name of Object.keys(AT_FLOOR)) {
    it(`refuses a ${name} of 31 characters`, () => {
      snapshotEnv()
      for (const [k, v] of Object.entries(AT_FLOOR)) process.env[k] = v
      // One character below the floor: proves the boundary, not merely that "short" is rejected.
      process.env[name] = 'x'.repeat(31)
      expect(() => resolveBootSecrets()).toThrow(new RegExp(name))
    })
  }

  it('metrics: off by default; on requires a token', () => {
    snapshotEnv()
    expect(resolveMetricsBoot()).toEqual({ enabled: false })
    process.env.METRICS_ENABLED = 'true'
    expect(() => resolveMetricsBoot()).toThrow(/METRICS_TOKEN/)
    process.env.METRICS_TOKEN = 'x'.repeat(31)
    expect(() => resolveMetricsBoot()).toThrow(/min 32 chars/)
    process.env.METRICS_TOKEN = 'metrics-token-32-characters-long!!!'
    expect(resolveMetricsBoot()).toEqual({
      enabled: true,
      token: 'metrics-token-32-characters-long!!!',
    })
  })

  it('metrics: the token is a secret like the others — METRICS_TOKEN_FILE wins over the inline value', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kl-metrics-'))
    try {
      const file = join(dir, 'metrics_token')
      writeFileSync(file, 'token-from-file-32-characters-long!!\n')
      process.env.METRICS_ENABLED = 'true'
      process.env.METRICS_TOKEN = 'inline-token-32-characters-long!!!!!'
      process.env.METRICS_TOKEN_FILE = file
      expect(resolveMetricsBoot()).toEqual({
        enabled: true,
        token: 'token-from-file-32-characters-long!!',
      })
      process.env.METRICS_TOKEN_FILE = join(dir, 'missing')
      expect(() => resolveMetricsBoot()).toThrow(/METRICS_TOKEN_FILE is set/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('skipMigrationsOnBoot reads SKIP_MIGRATIONS', () => {
    expect(skipMigrationsOnBoot()).toBe(false)
    process.env.SKIP_MIGRATIONS = 'true'
    expect(skipMigrationsOnBoot()).toBe(true)
  })
})

describe('parsePayloadKeyring — every refusal is a state that would otherwise start green', () => {
  const CURRENT = 'current-generation-secret-min32chars!!'
  const OLDER = 'previous-generation-secret-min32chars!'

  it('defaults to generation 1 with no history — a deployment that never rotated', () => {
    const ring = parsePayloadKeyring(CURRENT, undefined, undefined)
    expect(ring.generation).toBe(1)
    expect(ring.secret).toBe(CURRENT)
    expect(ring.previous.size).toBe(0)
  })

  it('treats a blank generation as unset, not as zero', () => {
    // Compose hands an unset `${VAR:-}` through as an empty string.
    expect(parsePayloadKeyring(CURRENT, '', '').generation).toBe(1)
    expect(parsePayloadKeyring(CURRENT, '   ', '  ').generation).toBe(1)
  })

  it('parses a rotation in progress', () => {
    const ring = parsePayloadKeyring(CURRENT, '3', `1:${OLDER}a,2:${OLDER}b`)
    expect(ring.generation).toBe(3)
    expect(ring.previous.get(1)).toBe(`${OLDER}a`)
    expect(ring.previous.get(2)).toBe(`${OLDER}b`)
  })

  it.each(['0', '-1', '1.5', 'two', 'NaN'])('refuses generation %j', (bad) => {
    expect(() => parsePayloadKeyring(CURRENT, bad, undefined)).toThrow(/positive integer/)
  })

  it('refuses a previous entry that is not "<generation>:<secret>"', () => {
    expect(() => parsePayloadKeyring(CURRENT, '2', OLDER)).toThrow(/<generation>:<secret>/)
  })

  it('refuses a previous secret shorter than the current minimum', () => {
    expect(() => parsePayloadKeyring(CURRENT, '2', '1:tooshort')).toThrow(/32 characters/)
  })

  it('refuses a previous entry claiming the CURRENT generation, which would shadow the write key', () => {
    expect(() => parsePayloadKeyring(CURRENT, '2', `2:${OLDER}`)).toThrow(/CURRENT generation/)
  })

  it('refuses the same generation named twice — which secret wins would depend on parse order', () => {
    expect(() => parsePayloadKeyring(CURRENT, '3', `1:${OLDER}a,1:${OLDER}b`)).toThrow(/twice/)
  })

  it('refuses a previous secret equal to the current one — a rotation that rotated nothing', () => {
    // The likeliest copy-paste during an incident, and the one that leaves the operator believing
    // the exposed secret has been retired.
    expect(() => parsePayloadKeyring(CURRENT, '2', `1:${CURRENT}`)).toThrow(/not a rotation/)
  })
})

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url))

/** `NAME=value` lines of an env file this repository ships (comments and blanks skipped). */
function envFile(name: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const raw of readFileSync(join(ROOT, name), 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(raw.trim())
    if (match) out.set(match[1], match[2].replace(/^['"]|['"]$/g, ''))
  }
  return out
}

/** The secrets the API holds to the placeholder rule, as the env files name them. */
const CHECKED_SECRETS = [
  'SYNC_PAYLOAD_SECRET',
  'SYNC_IDENTITY_SECRET',
  'PERSON_SESSION_SECRET',
  'SYNC_TOKEN_PEPPER',
  'METRICS_TOKEN',
  'PLATFORM_OPERATOR_PASSWORD',
  'SYNC_ENROLL_SECRET',
] as const

/**
 * Pins the placeholder and committed-value refusals: a length floor alone would accept
 * `.env.prod.example`'s `CHANGE_ME_openssl_rand_base64_32_…` placeholders (47 to 57 characters),
 * and would not catch a copied `.env.demo` booting a real installation on public secrets.
 */
describe('runtimeConfig — no public secret under NODE_ENV=production', () => {
  const touched = [
    ...CHECKED_SECRETS,
    'NODE_ENV',
    'CORS_ORIGIN',
    'SYNC_ACCEPT_DEMO_SECRETS',
    'METRICS_ENABLED',
    'PLATFORM_OPERATOR_USERNAME',
    'SYNC_PAYLOAD_SECRET_PREVIOUS',
    'SYNC_PAYLOAD_KEY_GENERATION',
  ] as const
  const saved = new Map<string, string | undefined>()

  beforeEach(() => {
    for (const k of touched) saved.set(k, process.env[k])
  })

  afterEach(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  /** Load an env file's values for the secrets under test, the way Compose hands them over. */
  function useEnvFile(name: string, overrides: Record<string, string> = {}): void {
    const file = envFile(name)
    for (const key of [...CHECKED_SECRETS, 'CORS_ORIGIN', 'SYNC_ACCEPT_DEMO_SECRETS']) {
      const value = file.get(key)
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    for (const [k, v] of Object.entries(overrides)) process.env[k] = v
  }

  it('refuses every CHANGE_ME placeholder of the production template, by name and without the value', () => {
    useEnvFile('.env.prod.example')
    process.env.NODE_ENV = 'production'
    const template = envFile('.env.prod.example')
    for (const name of ['SYNC_PAYLOAD_SECRET', 'PERSON_SESSION_SECRET', 'SYNC_TOKEN_PEPPER']) {
      // Long enough for the floor — the length check alone accepted them.
      expect(template.get(name)!.length).toBeGreaterThanOrEqual(32)
    }
    let thrown: unknown
    try {
      resolveBootSecrets()
    } catch (err) {
      thrown = err
    }
    expect(String(thrown)).toMatch(/placeholder/)
    expect(String(thrown)).not.toContain(template.get('SYNC_PAYLOAD_SECRET'))
    for (const name of ['SYNC_PAYLOAD_SECRET', 'PERSON_SESSION_SECRET', 'SYNC_TOKEN_PEPPER']) {
      expect(() => refusePublicSecret(name, template.get(name))).toThrow(new RegExp(name))
    }
    expect(() =>
      refusePublicSecret('PLATFORM_OPERATOR_PASSWORD', template.get('PLATFORM_OPERATOR_PASSWORD')),
    ).toThrow(/PLATFORM_OPERATOR_PASSWORD/)
  })

  it('lists every secret value the repository commits', () => {
    const committed = ['.env.demo', '.env.example'].flatMap((file) => {
      const values = envFile(file)
      return CHECKED_SECRETS.flatMap((name) => {
        const value = values.get(name)
        return value === undefined ? [] : [{ where: `${file} ${name}`, value }]
      })
    })
    // Both files carry most of them: a parse that found nothing would pass on any list.
    expect(committed.length).toBeGreaterThanOrEqual(8)
    const missing = committed.filter(({ value }) => !COMMITTED_SECRET_VALUES.has(value))
    expect(missing.map((m) => m.where)).toEqual([])
  })

  it('refuses the committed demo secrets in production without the demo flag', () => {
    useEnvFile('.env.demo')
    delete process.env.SYNC_ACCEPT_DEMO_SECRETS
    process.env.NODE_ENV = 'production'
    expect(() => resolveBootSecrets()).toThrow(/committed in this repository|placeholder/)
    expect(() => refusePublicSecret('PERSON_SESSION_SECRET', process.env.PERSON_SESSION_SECRET)).toThrow(
      /committed in this repository/,
    )
  })

  it('boots the demo stack on its own file: the flag and loopback origins', () => {
    useEnvFile('.env.demo')
    process.env.NODE_ENV = 'production'
    process.env.METRICS_ENABLED = 'true'
    expect(demoSecretsAccepted()).toBe(true)
    expect(() => resolveBootSecrets()).not.toThrow()
    expect(() => resolveMetricsBoot()).not.toThrow()
    expect(() =>
      refusePublicSecret('PLATFORM_OPERATOR_PASSWORD', process.env.PLATFORM_OPERATOR_PASSWORD),
    ).not.toThrow()
  })

  it('stops honouring the flag once any origin is a real domain — a copied demo file refuses', () => {
    useEnvFile('.env.demo', { CORS_ORIGIN: 'https://clinic.example,http://kenelafia.localhost' })
    process.env.NODE_ENV = 'production'
    expect(demoSecretsAccepted()).toBe(false)
    expect(() => resolveBootSecrets()).toThrow(/Refusing to start/)
    for (const origin of ['*', '', 'http://127.0.0.1.example', 'not a url']) {
      expect(demoSecretsAccepted({ SYNC_ACCEPT_DEMO_SECRETS: 'true', CORS_ORIGIN: origin })).toBe(false)
    }
    expect(
      demoSecretsAccepted({
        SYNC_ACCEPT_DEMO_SECRETS: 'true',
        CORS_ORIGIN: 'http://localhost:5173, http://127.0.0.1:3100,http://demo.kenelafia.localhost',
      }),
    ).toBe(true)
    expect(demoSecretsAccepted({ SYNC_ACCEPT_DEMO_SECRETS: '1', CORS_ORIGIN: 'http://localhost' })).toBe(
      false,
    )
  })

  it('refuses a placeholder kept as a previous key generation', () => {
    useEnvFile('.env.demo')
    delete process.env.SYNC_ACCEPT_DEMO_SECRETS
    process.env.NODE_ENV = 'production'
    process.env.SYNC_PAYLOAD_SECRET = 'payload-secret-32-characters-long!!!'
    process.env.SYNC_IDENTITY_SECRET = 'identity-secret-32-characters-long!!'
    process.env.PERSON_SESSION_SECRET = 'person-session-secret-32-chars!!!!!!'
    process.env.SYNC_TOKEN_PEPPER = 'token-pepper-32-characters-long!!!!!'
    process.env.SYNC_PAYLOAD_KEY_GENERATION = '2'
    process.env.SYNC_PAYLOAD_SECRET_PREVIOUS = '1:CHANGE_ME_the_previous_secret_value_123456'
    expect(() => resolvePayloadKeyringBoot()).toThrow(/SYNC_PAYLOAD_SECRET_PREVIOUS generation 1/)
  })

  it('refuses a placeholder operator password before touching the database', async () => {
    process.env.NODE_ENV = 'production'
    delete process.env.SYNC_ACCEPT_DEMO_SECRETS
    process.env.PLATFORM_OPERATOR_USERNAME = 'platform'
    process.env.PLATFORM_OPERATOR_PASSWORD = envFile('.env.prod.example').get(
      'PLATFORM_OPERATOR_PASSWORD',
    )!
    const untouched = {
      query: () => {
        throw new Error('the database must not be reached')
      },
    } as unknown as import('pg').Pool
    await expect(ensurePlatformOperator(untouched)).rejects.toThrow(/PLATFORM_OPERATOR_PASSWORD/)
  })

  it('leaves the native development stack alone — placeholders are its norm', () => {
    useEnvFile('.env.example')
    process.env.NODE_ENV = 'development'
    expect(() => resolveBootSecrets()).not.toThrow()
    expect(() => refusePublicSecret('SYNC_ENROLL_SECRET', process.env.SYNC_ENROLL_SECRET)).not.toThrow()
  })
})
