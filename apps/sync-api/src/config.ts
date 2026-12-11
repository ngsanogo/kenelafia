/**
 * Runtime configuration SSOT for the sync API — validated once at startup.
 *
 * Boot secrets and the metrics seam are Zod-validated in `runtimeConfig.ts`.
 * This module keeps the call-site helpers and the non-secret knobs.
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import {
  resolveBootSecrets,
  resolveLegacyEnrollSecret,
  resolvePayloadKeyringBoot,
  resolveIdentityKeyringBoot,
} from './runtime/runtimeConfig.js'
import type { PayloadKeyring } from './crypto/payloadCrypto.js'

export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production'
}

/**
 * Boot check for the enrollment doors. Production enrolls with a site installation key
 * (`X-Site-Enroll-Token`) and nothing else; the shared secret exists only for the development and
 * demo stack, so it is required exactly when {@link legacyEnrollEnabled} — and then fail-closed.
 */
export function requireEnrollConfig(): void {
  if (legacyEnrollEnabled()) resolveLegacyEnrollSecret()
}

/** The development enrollment secret. Only reachable while {@link legacyEnrollEnabled}. */
export function requireLegacyEnrollSecret(): string {
  if (!legacyEnrollEnabled()) {
    throw new Error('The shared enrollment secret is disabled outside the development stack.')
  }
  return resolveLegacyEnrollSecret()
}

/**
 * Does `presented` match the development enrollment secret? False whenever the legacy door is
 * closed. Compared in constant time over fixed-length digests, so neither the secret's content nor
 * its length leaks through the response time — `===` returns at the first differing character.
 */
export function isLegacyEnrollSecret(presented: string | undefined): boolean {
  if (!legacyEnrollEnabled() || !presented) return false
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(presented), digest(requireLegacyEnrollSecret()))
}

/**
 * HMAC pepper for device bearer tokens — always required, never derived from another secret
 * (a shared enroll fallback would couple two blast radii).
 */
export function requireTokenPepper(): string {
  return resolveBootSecrets().SYNC_TOKEN_PEPPER
}

/**
 * HS256 secret for facility person-session JWTs — always required, distinct from the device-token
 * pepper so a leak of one cannot forge the other.
 */
export function requirePersonSessionSecret(): string {
  return resolveBootSecrets().PERSON_SESSION_SECRET
}

/**
 * AES-256 key material for at-rest payload encryption — always required (every environment).
 * Current generation only; readers of stored data must use {@link requirePayloadKeyring}.
 */
export function requirePayloadSecret(): string {
  return resolveBootSecrets().SYNC_PAYLOAD_SECRET
}

/** Every at-rest key generation this process can read, and the one it writes. */
export function requirePayloadKeyring(): PayloadKeyring {
  const boot = resolvePayloadKeyringBoot()
  return {
    current: { generation: boot.generation, secret: boot.secret },
    previous: boot.previous,
  }
}

/** Keyring for identifying Patient attributes (`identity.patient_identity`). */
export function requireIdentityKeyring(): PayloadKeyring {
  const boot = resolveIdentityKeyringBoot()
  return {
    current: { generation: boot.generation, secret: boot.secret },
    previous: boot.previous,
  }
}

/** CORS origins — must be named explicitly. Wildcard forbidden in production. */
export function resolveCorsOrigin(): string | string[] {
  const raw = process.env.CORS_ORIGIN?.trim()
  if (!raw) {
    throw new Error(
      'CORS_ORIGIN must be set explicitly (use * only for native local-dev, or an origin list).',
    )
  }
  if (raw === '*') {
    if (isProductionRuntime()) {
      throw new Error('CORS_ORIGIN must be set explicitly in production (no wildcard).')
    }
    return '*'
  }
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * A non-negative numeric knob, or `null` when unset/blank. Compose passes unset `${VAR:-}` as `""`,
 * and `Number('')` is `0` — never treat silence as zero on a retention or similar knob.
 */
export function readNonNegativeNumberEnv(name: string): number | null {
  const raw = process.env[name]?.trim()
  if (!raw) return null
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

/**
 * Destructive retention windows live in `retentionAuthorization.ts` (refuse blank; never a default
 * of 30). Legal minimums for those categories remain `TODO (legal)` in
 * `docs/compliance/retention-policy.md`.
 */

/** Dev-only: expose enroll secret to same-origin PWA for automated demo bootstrap. */
export function devEnrollSecretExposureEnabled(): boolean {
  return process.env.SYNC_EXPOSE_DEV_ENROLL_SECRET === 'true' && !isProductionRuntime()
}

/** Legacy open enrollment (demo/tests only): upsert site on device enroll without platform provisioning. */
function legacyEnrollEnabled(): boolean {
  return devEnrollSecretExposureEnabled()
}

// Observability — infrastructure signals only (no patient or per-site data).

/**
 * Backup heartbeat path (`infra/scripts/backup-all.sh`). Unset/blank ⇒ monitoring disabled (not a
 * fault); when set, a missing heartbeat is an alarm.
 */
export function backupStatusPath(): string | null {
  const raw = process.env.BACKUP_STATUS_PATH?.trim()
  // Empty string is unset — do not use `?? null` alone.
  if (!raw) return null
  return raw
}

/**
 * Max backup age before `down` (seconds). Default 48h for a nightly schedule; blank → default;
 * invalid non-blank refuses. Raw age is also on `/metrics` for a client-side threshold.
 */
export function backupMaxAgeSeconds(): number {
  const raw = process.env.BACKUP_MAX_AGE_SECONDS?.trim()
  if (!raw) return 48 * 60 * 60
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error('BACKUP_MAX_AGE_SECONDS must be a positive number when set.')
  }
  return parsed
}

/**
 * Filesystem whose free space is monitored. Default `/` — the container overlay usually shares the
 * host disk that holds volumes; override for a split-disk layout.
 */
export function diskMonitorPath(): string {
  const raw = process.env.DISK_MONITOR_PATH?.trim()
  // Empty string falls back to '/' — do not use `?? '/'` alone.
  if (!raw) return '/'
  return raw
}

/**
 * Minimum free fraction before the disk reads `down` (0–1). Default 0.05; blank → default;
 * invalid non-blank refuses.
 */
export function diskMinFreeRatio(): number {
  const raw = process.env.DISK_MIN_FREE_RATIO?.trim()
  if (!raw) return 0.05
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed >= 1) {
    throw new Error('DISK_MIN_FREE_RATIO must be a number strictly between 0 and 1 when set.')
  }
  return parsed
}

/** HTTP listen port. Blank/unset → 3000; invalid non-blank refuses at boot. */
export function readListenPort(): number {
  const raw = process.env.PORT?.trim()
  if (!raw) return 3000
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0 || !Number.isInteger(parsed)) {
    throw new Error('PORT must be a positive integer when set.')
  }
  return parsed
}

/**
 * Replica count behind one address — the process cannot discover siblings, so the operator
 * declares it. Blank/unset → 1; non-integer or < 1 refuses (not silently 1). Fail-closed when
 * this disagrees with {@link rateLimitScope} — see {@link requireRateLimitTopology}.
 */
export function rateLimitInstances(): number {
  const raw = process.env.RATE_LIMIT_INSTANCES?.trim()
  if (!raw) return 1
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error('RATE_LIMIT_INSTANCES must be an integer ≥ 1 when set.')
  }
  return parsed
}

/** What bounds request rate for this deployment. See `requireRateLimitTopology`. */
export type RateLimitScope = 'process' | 'edge'

/**
 * `process` (default) — in-process windows in `rateLimit.ts` are the control.
 * `edge` — a front shared limiter is first-rank; in-process budgets are per replica.
 * Unrecognised values refuse (a typo must not silently mean `process`).
 */
export function rateLimitScope(): RateLimitScope {
  const raw = process.env.RATE_LIMIT_SCOPE?.trim()
  if (!raw || raw === 'process') return 'process'
  if (raw === 'edge') return 'edge'
  throw new Error(`RATE_LIMIT_SCOPE must be 'process' or 'edge' when set (got '${raw}').`)
}

/**
 * Fail-closed when multi-instance would silently multiply in-process per-IP budgets. More than one
 * instance requires `RATE_LIMIT_SCOPE=edge` (a deliberate claim of a front limiter). Call at boot.
 */
export function requireRateLimitTopology(): void {
  const instances = rateLimitInstances()
  const scope = rateLimitScope()
  if (instances > 1 && scope === 'process') {
    throw new Error(
      `RATE_LIMIT_INSTANCES=${instances} with RATE_LIMIT_SCOPE=process: the in-process rate ` +
        'limiter keeps counters per process, so every per-IP budget would be multiplied by ' +
        `${instances} with nothing bounding the total. Either run a single instance, or put a ` +
        'shared limiter in front (Ingress/Traefik) and set RATE_LIMIT_SCOPE=edge to record that ' +
        'it is the first-rank control.',
    )
  }
}
