/** Platform provisioning contract — operator console ↔ sync-api (no PHI). */

import type { SiteSubscription } from './commercial.js'
import type { ModuleId } from './modules.js'

/** Initial SMS credit granted with a new facility (same bounds as `POST …/sms-credits`). */
export const CREATE_SITE_SMS_CREDIT_MAX = 100_000

export type SiteStatus = 'active' | 'suspended' | 'deleted'

export interface PlatformLoginRequest {
  username: string
  password: string
}

export interface PlatformLoginResponse {
  token: string
  username: string
  expiresAt: string
}

export interface BootstrapAdminInput {
  name: string
  username: string
  password: string
  role?: 'ItAdmin'
}

export interface CreateSiteRequest {
  name: string
  codePrefix: string
  bootstrapAdmin: BootstrapAdminInput
  /**
   * The facility's IANA time zone (`Africa/Bamako`), stored in `SiteConfig.timeZone`. Required: the
   * server cannot tell what "now" is on the facility's wall without it, so a facility created
   * without one could not take a booking or send a reminder at the right time.
   */
  timeZone: string
  /** The currency the facility counts in, stored in `SiteConfig.currency` for good. Absent: XOF. */
  currency?: string
  /**
   * Optional sellable modules to turn ON for this practice (contract entitlements).
   * Only `true` for {@link SELLABLE_MODULE_IDS}; Settings does not shop for these.
   */
  moduleFlags?: Partial<Record<ModuleId, boolean>>
  /**
   * The demo request this facility is created from: the same transaction marks it
   * converted and carries its contact and offer onto the facility's contract.
   */
  leadId?: string
  /**
   * Contract terms written in the same transaction as creation (paid pilot). When omitted, a lead
   * still copies its offer and billing contact; dates and SMS credit stay unset until the operator
   * edits the contract later.
   */
  subscription?: SiteSubscription
  /**
   * Initial text-message credit granted in the same transaction (`1`…`CREATE_SITE_SMS_CREDIT_MAX`).
   * Omitted or `0` means none.
   */
  smsCredit?: number
}

/** Replace the sellable optional overrides on an existing practice (platform console). */
export interface UpdateSiteModulesRequest {
  moduleFlags: Partial<Record<ModuleId, boolean>>
}

export interface SiteSummary {
  siteId: string
  name: string
  codePrefix: string
  status: SiteStatus
  /** Operator has checked the facility's documents. */
  verified: boolean
  /** Ready justificatifs waiting on / reviewed for this facility. */
  verificationDocumentsReady: number
  createdAt: string
  deviceCount: number
  bootstrapActivated: boolean
  /** Sellable optional modules currently entitled (true overrides only). */
  entitlements: ModuleId[]
  /** The city its configuration names, `''` when unset — what the console searches besides the name. */
  city: string
  /** The first administrator's sign-in identifier, for the welcome sheet. */
  adminUsername: string | null
  /** The contract the operator recorded. */
  subscription: SiteSubscription
  /** Text-message credit left. */
  smsBalance: number
}

export interface CreateSiteResponse {
  site: SiteSummary
  /** One-time installation key — store securely, shown once. */
  installationKey: string
  bootstrapAdmin: {
    userId: string
    name: string
    username: string
    role: string
  }
}

export interface ListSitesResponse {
  sites: SiteSummary[]
  serverTime: string
}
