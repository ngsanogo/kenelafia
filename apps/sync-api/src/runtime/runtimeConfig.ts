/**
 * Boot-time runtime config — Zod-validated, fail-closed.
 *
 * Secrets still resolve via `readSecretEnv` (`NAME` or `NAME_FILE`) so Docker/K8s
 * secret mounts stay out of `environ`. Zod then enforces length/shape once.
 */

import { z } from 'zod'
import { readSecretEnv } from '../crypto/secretEnv.js'

/**
 * ONE floor for every boot secret.
 *
 * All four are long-lived shared secrets, including the two that key HMAC-SHA256
 * (`SYNC_TOKEN_PEPPER`, over every device bearer token) and HS256 (`PERSON_SESSION_SECRET`, over
 * every facility person session): a short operator-chosen passphrase is far below the output width
 * of the primitives it keys, so nothing justifies a lower floor for them.
 *
 * The development enrollment secret (`SYNC_ENROLL_SECRET`, {@link resolveLegacyEnrollSecret}) is
 * held to the same floor whenever it is required: it is the same class of secret, and leaving it
 * behind would rebuild the exact inconsistency this closes. A generator that draws 32 BYTES —
 * roughly 43 url-safe characters — produces nothing this floor refuses, so no generated install is
 * affected; only a hand-written short secret is, and that is the case worth refusing.
 *
 * Measured in CHARACTERS, not bytes, because that is what an operator counts when they paste one.
 */
const bootSecret = z.string().min(32)

/**
 * Text an env template puts where a generated value belongs. A value that carries it was copied,
 * not generated: `.env.prod.example`'s `CHANGE_ME_…` lines are 47 to 57 characters long, so the
 * length floor alone let every one of them boot.
 */
const PLACEHOLDER = /change[_-]?me/i

/**
 * Every secret value this repository commits — `.env.demo` and `.env.example`. They are public by
 * construction: anyone with the source can sign a session or read a payload with them.
 * `runtimeConfig.test.ts` reads both files and fails when one of their secret values is missing
 * here, so a value committed later cannot slip past the refusal below.
 */
export const COMMITTED_SECRET_VALUES: ReadonlySet<string> = new Set([
  // .env.demo
  'dev-payload-secret-change-me-min32-chars!!',
  'dev-identity-secret-change-me-min32-chars!!',
  'dev-person-session-secret-min32-chars',
  'dev-token-pepper-change-me-min32-chars',
  'demo-metrics-token-not-a-secret-32chars',
  'DemoPlatformOp2026!xx',
  // .env.example
  'dev-enroll-secret-change-me-min32-chars',
  'dev-payload-secret-change-me-min32-chars',
  'dev-identity-secret-change-me-min32-chars',
  'change-me-platform-min16',
])

/** A loopback origin: `localhost`, a `*.localhost` name, `127.0.0.1` or `[::1]`. */
function isLoopbackOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname
    return (
      host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]'
    )
  } catch {
    return false
  }
}

/**
 * Does this process accept the committed demo secrets? Only when it says so EXPLICITLY
 * (`SYNC_ACCEPT_DEMO_SECRETS=true`, set by `.env.demo` alone) AND every browser origin it serves is
 * a loopback name. The second half is what keeps a copied `.env.demo` from booting a real
 * installation: the day `CORS_ORIGIN` names a domain people can reach, the flag stops counting and
 * the public secrets are refused like any placeholder.
 */
export function demoSecretsAccepted(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.SYNC_ACCEPT_DEMO_SECRETS !== 'true') return false
  const origins = (env.CORS_ORIGIN ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)
  return origins.length > 0 && origins.every(isLoopbackOrigin)
}

/**
 * Refuse, under `NODE_ENV=production`, a secret anyone can read: a template placeholder or a value
 * this repository commits. Outside production (the native development stack, the suites) those
 * values are the norm, and nothing real is protected by them.
 *
 * The message names the variable and why, never the value: a boot log is not a place for a secret,
 * even a public one.
 */
export function refusePublicSecret(name: string, value: string | undefined): void {
  if (value === undefined || process.env.NODE_ENV !== 'production' || demoSecretsAccepted()) return
  const issue = PLACEHOLDER.test(value)
    ? 'still holds a template placeholder (CHANGE_ME…)'
    : COMMITTED_SECRET_VALUES.has(value)
      ? 'is a value committed in this repository, readable by anyone'
      : null
  if (!issue) return
  throw new Error(
    `${name} ${issue}. Generate it from 32 random bytes. Refusing to start. (Only the local demo ` +
      'accepts its own committed values: SYNC_ACCEPT_DEMO_SECRETS=true with loopback CORS origins.)',
  )
}

/** Secrets every sync-api process must have before accepting traffic. */
const bootSecretsSchema = z.object({
  SYNC_TOKEN_PEPPER: bootSecret,
  SYNC_PAYLOAD_SECRET: bootSecret,
  /**
   * Distinct from SYNC_PAYLOAD_SECRET: encrypts identifying Patient attributes in the identity
   * vault (privacy-by-design). Must differ from the clinical payload secret.
   */
  SYNC_IDENTITY_SECRET: bootSecret,
  /** HS256 key for facility person-session JWTs. */
  PERSON_SESSION_SECRET: bootSecret,
})

export type BootSecrets = z.infer<typeof bootSecretsSchema>

/**
 * Metrics seam: off by default; when on, a bearer token is mandatory.
 * Modelled as a discriminated union so Zod encodes the fail-closed rule.
 */
const metricsBootSchema = z.discriminatedUnion('enabled', [
  z.object({ enabled: z.literal(false) }),
  // The same boot floor as every other long-lived shared secret of this process.
  z.object({ enabled: z.literal(true), token: bootSecret }),
])

export type MetricsBoot = z.infer<typeof metricsBootSchema>

export function resolveBootSecrets(): BootSecrets {
  const parsed = bootSecretsSchema.safeParse({
    SYNC_TOKEN_PEPPER: readSecretEnv('SYNC_TOKEN_PEPPER'),
    SYNC_PAYLOAD_SECRET: readSecretEnv('SYNC_PAYLOAD_SECRET'),
    SYNC_IDENTITY_SECRET: readSecretEnv('SYNC_IDENTITY_SECRET'),
    PERSON_SESSION_SECRET: readSecretEnv('PERSON_SESSION_SECRET'),
  })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path.join('.') || 'secrets'
    const name = String(issue?.path[0] ?? 'secret')
    throw new Error(
      `${name} is invalid (${path}: ${issue?.message ?? 'validation failed'}). Refusing to start.`,
    )
  }
  for (const [name, value] of Object.entries(parsed.data)) refusePublicSecret(name, value)
  if (parsed.data.SYNC_IDENTITY_SECRET === parsed.data.SYNC_PAYLOAD_SECRET) {
    throw new Error(
      'SYNC_IDENTITY_SECRET must differ from SYNC_PAYLOAD_SECRET (identity vault key separation). Refusing to start.',
    )
  }
  return parsed.data
}

/**
 * The shared enrollment secret of the development and demo stack (`X-Sync-Enroll-Secret`).
 *
 * Required ONLY where it can be used: `/api/v1/enroll` accepts it, and `/api/v1/dev/enroll-secret`
 * hands it to the PWA, solely when `SYNC_EXPOSE_DEV_ENROLL_SECRET=true` outside production
 * (`config.ts` `legacyEnrollEnabled`). A production process never reads it, so demanding it there
 * only made every deployment carry a secret nothing checks. Where the flag is on it is mandatory
 * and held to the boot floor: an open enrollment door with a short or missing key refuses to start.
 */
export function resolveLegacyEnrollSecret(): string {
  const parsed = bootSecret.safeParse(readSecretEnv('SYNC_ENROLL_SECRET'))
  if (!parsed.success) {
    throw new Error(
      'SYNC_ENROLL_SECRET is invalid (required, 32 characters minimum, while ' +
        'SYNC_EXPOSE_DEV_ENROLL_SECRET=true). Refusing to start.',
    )
  }
  refusePublicSecret('SYNC_ENROLL_SECRET', parsed.data)
  return parsed.data
}

/**
 * `SYNC_PAYLOAD_SECRET_PREVIOUS` — `k:secret` pairs, comma-separated, newest first by convention.
 *
 * A positional list ("previous, the one before that…") was rejected: the generation number is the
 * only thing that maps an envelope back to a key, so it has to be written down, not inferred from
 * an ordering an operator can silently get wrong while editing a file at 3am during an incident.
 */
const KEY_GENERATION_PAIR = /^([1-9][0-9]*):(.+)$/

export interface PayloadKeyringBoot {
  readonly generation: number
  readonly secret: string
  readonly previous: ReadonlyMap<number, string>
}

/**
 * Parse and validate the at-rest key generations. Every rejection below is a state in which the
 * process could still start and silently do the wrong thing:
 *
 * - a non-integer generation would make `k` unmatchable against any stored envelope;
 * - a duplicate generation would give one number two secrets, so which rows decrypt would depend on
 *   parse order;
 * - a previous entry reusing the CURRENT number would shadow the writing key;
 * - a previous secret equal to the current one is a rotation that rotated nothing — the single most
 *   likely copy-paste during an incident, and the one that leaves the operator believing the
 *   exposed secret is retired.
 */
export function parsePayloadKeyring(
  currentSecret: string,
  rawGeneration: string | undefined,
  rawPrevious: string | undefined,
): PayloadKeyringBoot {
  const generationText = rawGeneration?.trim()
  const generation = generationText ? Number(generationText) : 1
  if (!Number.isInteger(generation) || generation < 1) {
    throw new Error(
      `SYNC_PAYLOAD_KEY_GENERATION must be a positive integer (got ${JSON.stringify(generationText)}). Refusing to start.`,
    )
  }

  const previous = new Map<number, string>()
  for (const entry of (rawPrevious ?? '').split(',')) {
    const trimmed = entry.trim()
    if (trimmed === '') continue
    const match = KEY_GENERATION_PAIR.exec(trimmed)
    if (!match) {
      throw new Error(
        'SYNC_PAYLOAD_SECRET_PREVIOUS entries must be "<generation>:<secret>", comma-separated. Refusing to start.',
      )
    }
    const k = Number(match[1])
    const secret = match[2].trim()
    if (secret.length < 32) {
      throw new Error(
        `SYNC_PAYLOAD_SECRET_PREVIOUS generation ${k} is shorter than 32 characters. Refusing to start.`,
      )
    }
    if (k === generation) {
      throw new Error(
        `SYNC_PAYLOAD_SECRET_PREVIOUS names generation ${k}, which is the CURRENT generation. Refusing to start.`,
      )
    }
    if (previous.has(k)) {
      throw new Error(`SYNC_PAYLOAD_SECRET_PREVIOUS names generation ${k} twice. Refusing to start.`)
    }
    if (secret === currentSecret) {
      throw new Error(
        `SYNC_PAYLOAD_SECRET_PREVIOUS generation ${k} repeats the CURRENT secret — that is not a rotation. Refusing to start.`,
      )
    }
    previous.set(k, secret)
  }

  return { generation, secret: currentSecret, previous }
}

export function resolvePayloadKeyringBoot(): PayloadKeyringBoot {
  const boot = parsePayloadKeyring(
    resolveBootSecrets().SYNC_PAYLOAD_SECRET,
    process.env.SYNC_PAYLOAD_KEY_GENERATION,
    readSecretEnv('SYNC_PAYLOAD_SECRET_PREVIOUS'),
  )
  for (const [generation, secret] of boot.previous) {
    refusePublicSecret(`SYNC_PAYLOAD_SECRET_PREVIOUS generation ${generation}`, secret)
  }
  return boot
}

/** Identity vault keyring — same shape as the clinical payload keyring, distinct secret. */
export function resolveIdentityKeyringBoot(): PayloadKeyringBoot {
  return parsePayloadKeyring(
    resolveBootSecrets().SYNC_IDENTITY_SECRET,
    process.env.SYNC_IDENTITY_KEY_GENERATION,
    readSecretEnv('SYNC_IDENTITY_SECRET_PREVIOUS'),
  )
}

/**
 * The Prometheus `/metrics` seam, and the only place its settings are read. OFF unless
 * `METRICS_ENABLED=true`: no metrics surface exists until the operator opts in, and `/metrics`
 * answers 404. When on, the bearer token is required — network isolation alone is not enough if the
 * process is ever reachable outside the scrape network — and read like every other secret
 * (`METRICS_TOKEN_FILE` wins over `METRICS_TOKEN`), held to the boot floor and refused when it is a
 * committed value. Missing or weak, the process refuses to start. The endpoint is not routed
 * publicly (`/metrics` is outside `/api`); a Prometheus container reaches it over the internal
 * network only.
 */
export function resolveMetricsBoot(): MetricsBoot {
  const enabled = process.env.METRICS_ENABLED === 'true'
  if (!enabled) return { enabled: false }
  // `METRICS_TOKEN` or `METRICS_TOKEN_FILE`, like every other secret of this process.
  const parsed = metricsBootSchema.safeParse({
    enabled: true as const,
    token: readSecretEnv('METRICS_TOKEN'),
  })
  if (!parsed.success) {
    throw new Error(
      'METRICS_ENABLED=true requires METRICS_TOKEN or METRICS_TOKEN_FILE (min 32 chars). Refusing to start with an unauthenticated /metrics surface.',
    )
  }
  if (parsed.data.enabled) refusePublicSecret('METRICS_TOKEN', parsed.data.token)
  return parsed.data
}

/** True when the long-running process must NOT apply SQL migrations (Compose migrate Job owns that). */
export function skipMigrationsOnBoot(): boolean {
  return process.env.SKIP_MIGRATIONS === 'true'
}
