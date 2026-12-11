/**
 * Enter an establishment from `/pro/compte`: same server mint and local vault open as a facility
 * login (`completeRemoteLogin`, MFA via `/facility/mfa/complete`).
 *
 * A NEW vault is sealed with the account password. An existing vault sealed with another
 * password yields `local_password_mismatch` — re-wrapping without the old password is impossible.
 */
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { FacilityLoginResponse } from '@kenelafia/api-contract'
import type { AuthenticatedSession } from '@/auth/session'
import { LocalBootstrapError, MFA_CHALLENGE_CODES, completeRemoteLogin } from '@/auth/facilitySession'
import { loadMfaTrustForAccount, rememberAccountEntry } from '@/auth/mfaTrust'
import { FacilityHttpError, beginFacilityMfaWebAuthn, completeFacilityMfa } from '@/api/facility'
import { startAuthentication } from '@simplewebauthn/browser'
import type { EntryIntent } from './entryIntent'
import { EcosystemRequestError, type EcosystemClient } from './ecosystemClient'

/**
 * Local refusals: `local_password_mismatch`, `site_mismatch`, `local_bootstrap_failed`;
 * anything else is the server's problem code, forwarded so the screen can name it.
 */
export class EntryError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'EntryError'
  }
}

/** The establishment asks for a verification code before this workstation may enter. */
export class EntryMfaChallenge extends Error {
  constructor(
    readonly code: string,
    readonly ticket: string,
    readonly otpauthUrl?: string,
    readonly totpSecret?: string,
    readonly webauthnAvailable?: boolean,
  ) {
    super(code)
    this.name = 'EntryMfaChallenge'
  }
}

export interface EntryResult {
  site: SiteSingleton
  auth: AuthenticatedSession
  /** Shown once when recovery is enabled and this entry created the vault. */
  recoveryKey?: string
  /** True when this entry created the local site (the caller registers the workspace). */
  createdSite: boolean
}

export async function enterEstablishmentFromAccount(
  rt: AppRuntime,
  client: Pick<EcosystemClient, 'enter'>,
  localSite: SiteSingleton | null,
  intent: EntryIntent,
): Promise<EntryResult> {
  if (localSite && localSite.siteId !== intent.siteId) throw new EntryError('site_mismatch')

  const mfaTrustToken = loadMfaTrustForAccount(intent.siteId, intent.accountLogin)
  let remote
  try {
    remote = await client.enter({
      siteId: intent.siteId,
      password: intent.password,
      deviceId: rt.device.deviceId,
      deviceLabel: rt.device.label,
      ...(mfaTrustToken ? { mfaTrustToken } : {}),
    })
  } catch (err) {
    if (err instanceof EcosystemRequestError && MFA_CHALLENGE_CODES.has(err.code) && err.challenge) {
      throw new EntryMfaChallenge(
        err.code,
        err.challenge.ticket,
        err.challenge.otpauthUrl,
        err.challenge.totpSecret,
        err.challenge.webauthnAvailable,
      )
    }
    if (err instanceof EcosystemRequestError) throw new EntryError(err.code)
    throw err
  }
  return finishEntry(rt, remote, localSite, intent)
}

/** Finish MFA via `/facility/mfa/complete`, then open the vault like an unchallenged entry. */
export async function finishEntryMfa(
  rt: AppRuntime,
  localSite: SiteSingleton | null,
  intent: EntryIntent,
  ticket: string,
  code: string,
): Promise<EntryResult> {
  let remote
  try {
    remote = await completeFacilityMfa({ ticket, code: code.trim() })
  } catch (err) {
    if (err instanceof FacilityHttpError) throw new EntryError(err.code)
    throw err
  }
  return finishEntry(rt, remote, localSite, intent)
}

/** Same second step via passkey — shares `/facility/mfa/complete` with the facility login door. */
export async function finishEntryMfaWithPasskey(
  rt: AppRuntime,
  localSite: SiteSingleton | null,
  intent: EntryIntent,
  ticket: string,
): Promise<EntryResult> {
  let remote
  try {
    const began = await beginFacilityMfaWebAuthn(ticket)
    const assertion = await startAuthentication({ optionsJSON: began.options })
    remote = await completeFacilityMfa({
      ticket,
      webauthn: {
        challenge: began.options.challenge,
        response: assertion as unknown as Record<string, unknown>,
      },
    })
  } catch (err) {
    if (err instanceof FacilityHttpError) throw new EntryError(err.code)
    throw err
  }
  return finishEntry(rt, remote, localSite, intent)
}

async function finishEntry(
  rt: AppRuntime,
  remote: FacilityLoginResponse,
  localSite: SiteSingleton | null,
  intent: EntryIntent,
): Promise<EntryResult> {
  // Account login → facility user, so the next entry can find MFA trust.
  rememberAccountEntry(remote.site.siteId, intent.accountLogin, remote.user.userId)
  try {
    const done = await completeRemoteLogin(rt, remote, intent.password)
    return { ...done, createdSite: localSite === null }
  } catch (err) {
    if (err instanceof LocalBootstrapError) {
      throw new EntryError(
        err.reason === 'password_mismatch' ? 'local_password_mismatch' : 'local_bootstrap_failed',
      )
    }
    throw err
  }
}
