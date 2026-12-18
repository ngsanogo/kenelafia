/**
 * Shared helpers for sync CLI scripts — root `.env` SSOT, URL normalize, TLS, enroll.
 *
 * A new facility: platform operator → create site → sign in as its first administrator
 * (`cliEnroll`). A facility that exists: sign in as one of its accounts (`cliSignIn`). Fail-closed
 * RBAC refuses a role-less device; mutating sync needs the person session only a real sign-in mints.
 */

import { createHmac, randomBytes } from 'node:crypto'
import { loadRootEnv } from '@kenelafia/config/env'
import {
  hashPassword,
  PLATFORM_OPERATOR_MIN_PASSWORD_LENGTH,
  type CreateSiteRequest,
  type FacilityLoginRequest,
  type FacilityLoginResponse,
  type FacilityMfaCompleteRequest,
  type ProblemDetails,
  type ModuleId,
} from '@kenelafia/api-contract'
import { generateDek, importDek } from '@/core/keyvault'
import { SessionKeyProvider } from '../src/repo/keyProvider.js'
import { ENTITY_SECURITY } from '../src/repo/sealOptions.js'
import { ENTITY_TABLE, type KenelafiaDB } from '../src/repo/db/schema.js'
import type { Repositories } from '../src/repo/repositories.js'
import type { WriteContext } from '../src/repo/repository.js'
import { normalizeSyncApiBase } from '../src/sync/config.js'

loadRootEnv()

export interface CliEnrollRequest {
  /** Informational only: the platform mints the real site id (a UUID) — use the result's. */
  siteId: string
  siteName: string
  codePrefix: string
  deviceId: string
  deviceLabel?: string
  /**
   * Modules to entitle. Server parks changes for a disabled module (`module_disabled`), so gaps
   * after seeding pharmacy/imaging without flags are the module gate, not a sync defect.
   */
  moduleFlags?: Partial<Record<ModuleId, boolean>>
}

export interface CliEnrollResult {
  token: string
  siteId: string
  mode: 'platform'
  /**
   * Person-session JWT from facility sign-in. pushSync refuses without it; short-lived (~20 min).
   */
  personSession: string
}

function nonemptyEnv(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  return trimmed
}

function resolveSyncApiOrigin(): string {
  const fromEnv = nonemptyEnv(process.env.SYNC_API_URL) ?? nonemptyEnv(process.env.VITE_SYNC_API_URL)
  if (fromEnv) return normalizeSyncApiBase(fromEnv)
  // Explicit CLI default for native `pnpm sync:*` against `pnpm dev:api`.
  const fallback = 'http://localhost:3100'
  console.info(`[sync-cli] SYNC_API_URL / VITE_SYNC_API_URL unset — using ${fallback}`)
  return normalizeSyncApiBase(fallback)
}

export const syncApiOrigin = resolveSyncApiOrigin()

function isLocalHttpsOrigin(origin: string): boolean {
  return origin.startsWith('https://') && (origin.includes('.localhost') || origin.includes('127.0.0.1'))
}

/**
 * Refuse local HTTPS without an added CA. Disabling validation is a MITM hole for a CLI that
 * carries platform credentials — use http://localhost:3100 or NODE_EXTRA_CA_CERTS.
 */
export function assertLocalHttpsCaConfigured(
  origin: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!isLocalHttpsOrigin(origin)) return
  if (nonemptyEnv(env.NODE_EXTRA_CA_CERTS)) return
  throw new Error(
    `[sync-cli] ${origin} is local HTTPS with a self-signed Traefik cert, and ` +
      'NODE_EXTRA_CA_CERTS is unset. Refusing to disable certificate validation.\n' +
      'Use SYNC_API_URL=http://localhost:3100 (pnpm dev:api / .env.example default), or start with\n' +
      'NODE_EXTRA_CA_CERTS=/path/to/traefik-ca.pem so Node trusts that cert without weakening TLS.',
  )
}

/** Setup step for CLI scripts — see {@link assertLocalHttpsCaConfigured}. */
export function allowDevTlsIfNeeded(): void {
  assertLocalHttpsCaConfigured(syncApiOrigin)
}

/** Fetch for sync CLI scripts — TLS validation always stays on. */
export function syncFetch(input: string, init?: RequestInit): Promise<Response> {
  return fetch(input, init)
}

export function syncApiUrl(path: string): string {
  const p = path.startsWith('/') ? path : `/${path}`
  return `${syncApiOrigin}${p}`
}

async function readErrorBody(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as Partial<ProblemDetails>
    const fields = body.errors?.map((e) => `${e.field} ${e.code}`).join(', ')
    if (body.code) return fields ? `${body.code} (${fields})` : body.code
  } catch {
    /* not a problem document: the status line is all there is */
  }
  return res.statusText || String(res.status)
}

/** The code an authenticator shows now for a base32 secret (RFC 6238: SHA-1, 6 digits, 30 s). */
function authenticatorCode(secretBase32: string): string {
  const bits = [...secretBase32]
    .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
    .join('')
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
  const mac = createHmac('sha1', key).update(counter).digest()
  const offset = mac[mac.length - 1] & 0x0f
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

async function enrollViaPlatform(body: CliEnrollRequest): Promise<CliEnrollResult> {
  const username = process.env.PLATFORM_OPERATOR_USERNAME?.trim()
  const password = process.env.PLATFORM_OPERATOR_PASSWORD?.trim()
  if (!username) {
    throw new Error('Platform enrolment impossible: set PLATFORM_OPERATOR_USERNAME in `.env`.')
  }
  if (!password || password.length < PLATFORM_OPERATOR_MIN_PASSWORD_LENGTH) {
    throw new Error(
      `Platform enrolment impossible: set PLATFORM_OPERATOR_PASSWORD (≥${PLATFORM_OPERATOR_MIN_PASSWORD_LENGTH}) in \`.env\` ` +
        '(for `pnpm demo`, the value in `.env.demo`).',
    )
  }

  const loginRes = await syncFetch(syncApiUrl('/api/v1/platform/login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  if (!loginRes.ok) {
    const reason = await readErrorBody(loginRes)
    // The operator's authenticator is enrolled once and its secret never shown again, so a script
    // cannot answer it: a local API for these scripts runs with the second factor off.
    const hint = reason.startsWith('auth.mfa_')
      ? ' — run the API with PLATFORM_OPERATOR_MFA_REQUIRED=false (local only)'
      : ''
    throw new Error(`Platform operator login failed (${loginRes.status}): ${reason}${hint}`)
  }
  const { token: platformToken } = (await loginRes.json()) as { token: string }

  const adminUser = `cli-${body.deviceId.replace(/-/g, '').slice(0, 12)}`
  const bootstrapPassword = `${randomBytes(18).toString('base64url')}!1Cli`
  // Typed, so that a field the server comes to require fails the typecheck here instead of every
  // run of the scripts.
  const site: CreateSiteRequest = {
    name: body.siteName,
    codePrefix: body.codePrefix,
    timeZone: 'Africa/Bamako',
    ...(body.moduleFlags ? { moduleFlags: body.moduleFlags } : {}),
    bootstrapAdmin: {
      name: 'CLI Bootstrap Admin',
      username: adminUser,
      password: bootstrapPassword,
      role: 'ItAdmin',
    },
  }
  const createRes = await syncFetch(syncApiUrl('/api/v1/platform/sites'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${platformToken}`,
    },
    body: JSON.stringify(site),
  })
  if (!createRes.ok) {
    throw new Error(
      `Platform site creation failed (${createRes.status}): ${await readErrorBody(createRes)}`,
    )
  }
  const created = (await createRes.json()) as {
    site: { siteId: string; name: string; codePrefix: string }
    installationKey: string
  }

  // Sign in as bootstrap admin so the device token carries ItAdmin. Fail-closed RBAC refuses a
  // role-less device; the seeding CLI must be an authenticated user like a real one.
  const loggedIn = await cliSignIn({
    siteId: created.site.siteId,
    username: adminUser,
    password: bootstrapPassword,
    deviceId: body.deviceId,
    deviceLabel: body.deviceLabel,
    installationKey: created.installationKey,
  })
  return {
    token: loggedIn.deviceToken,
    siteId: created.site.siteId,
    mode: 'platform',
    personSession: loggedIn.personSession,
  }
}

type SignedIn = Pick<FacilityLoginResponse, 'deviceToken' | 'personSession' | 'user' | 'site'>

/**
 * Signs a workstation in to a facility that exists, as one of its accounts. An administrator's
 * first sign-in enrols an authenticator: the script answers with the secret the challenge carries,
 * as a person would.
 */
export async function cliSignIn(request: FacilityLoginRequest): Promise<SignedIn> {
  const signinRes = await syncFetch(syncApiUrl('/api/v1/facility/login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })
  if (signinRes.ok) return (await signinRes.json()) as SignedIn
  const challenge = (await signinRes.json().catch(() => ({}))) as Partial<ProblemDetails>
  if (
    challenge.code !== 'auth.mfa_enrollment_required' ||
    !challenge.mfaTicket ||
    !challenge.totpSecret
  ) {
    throw new Error(
      `CLI facility login failed (${signinRes.status}): ${challenge.code ?? signinRes.statusText}`,
    )
  }
  const complete: FacilityMfaCompleteRequest = {
    ticket: challenge.mfaTicket,
    code: authenticatorCode(challenge.totpSecret),
  }
  const completeRes = await syncFetch(syncApiUrl('/api/v1/facility/mfa/complete'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(complete),
  })
  if (!completeRes.ok) {
    throw new Error(
      `CLI facility second factor failed (${completeRes.status}): ${await readErrorBody(completeRes)}`,
    )
  }
  return (await completeRes.json()) as SignedIn
}

/**
 * Enrolls via platform provisioning. Always use returned `siteId` and pass `personSession` to push.
 */
export async function cliEnroll(body: CliEnrollRequest): Promise<CliEnrollResult> {
  // Fail-closed RBAC: role-less shared-secret enrolment can no longer read or seed PHI.
  return enrollViaPlatform(body)
}

/**
 * Session key provider with a fresh DEK so the bench writes sealed rows. Without a provider,
 * repositories silently write cleartext — a shape production never stores. One DEK per run, shared
 * across simulated workstations of the site (site vault, not per-device).
 */
export async function cliKeyProvider(): Promise<SessionKeyProvider> {
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  return kp
}

/**
 * Throw unless every sealing-kind row is sealed — stops an unsealed bench looking green. Derived
 * from ENTITY_SECURITY. Returns rows checked so a zero check is not success.
 */
export async function assertLocalStoreSealed(db: KenelafiaDB): Promise<number> {
  let checked = 0
  for (const [kind, security] of Object.entries(ENTITY_SECURITY)) {
    if (!security?.seal) continue
    const table = ENTITY_TABLE[kind as keyof typeof ENTITY_TABLE]
    const rows = (await db.table(table).toArray()) as { id?: string; enc?: unknown }[]
    for (const row of rows) {
      if (row.enc == null) {
        // Avoid quoting the key-less construction call — sealedByDefault sweep matches that on
        // raw source and only strips comments, not string literals.
        throw new Error(
          `UNSEALED BENCH: ${kind} ${row.id ?? '?'} is stored in clear text. ` +
            'Were the repositories built without a second argument (key provider)? ' +
            'A cleartext bench validates a path production never takes.',
        )
      }
      checked++
    }
  }
  return checked
}

/**
 * Ensures a syncable User exists locally before clinical writes — server rejects unknown authors.
 * Must run before any other repository create (lowest changelog seq → pushed first).
 */
export async function ensureBootstrapAuthor(
  repos: Repositories,
  ctx: WriteContext,
  opts: { name?: string; username?: string } = {},
): Promise<void> {
  const existing = await repos.users.get(ctx.userId)
  if (existing) return
  const passwordHash = await hashPassword('CliSyncBootstrap2024!')
  const username = (opts.username ?? `cli-${ctx.siteId.slice(0, 12)}`).toLowerCase()
  await repos.users.create(
    {
      id: ctx.userId,
      name: opts.name ?? 'CLI Sync Author',
      username,
      role: ctx.role,
      passwordHash,
    },
    ctx,
  )
}
