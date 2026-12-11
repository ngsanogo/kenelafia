/**
 * Commercial wire shapes: plans, site subscriptions, demo leads. No patient data. Nothing here
 * takes a payment, meters usage or locks out a facility — prices are shown; the operator records pay.
 */

import { isIsoDate } from './bookingSlots.js'
import { SELLABLE_MODULE_IDS, moduleDependencyField, type ModuleId } from './modules.js'
import type { FieldError, ValidationErrorCode } from './problems.js'

type Rejection = { ok: false; errors: FieldError[] }
type Result<T> = { ok: true; value: T } | Rejection

function fail(field: string, code: ValidationErrorCode): Rejection {
  return { ok: false, errors: [{ field, code }] }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** C0/DEL (and, unless `multiline`, newline/tab). Code points — avoids oxlint no-control-regex. */
export function hasControlCharacter(value: string, multiline = false): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0
    if (code === 127) return true
    if (code >= 32) continue
    if (multiline && (code === 10 || code === 9)) continue
    return true
  }
  return false
}

type TextCheck = { ok: true; value: string } | { ok: false; code: ValidationErrorCode }

/**
 * A human-typed text field: a string, trimmed, at most `max` characters, without control
 * characters (a line break only when `multiline`). `required` refuses a blank one; an optional one
 * that is absent, null or blank reads as `''`.
 */
function text(raw: unknown, max: number, opts: { required: boolean; multiline?: boolean }): TextCheck {
  if (raw === undefined || raw === null) {
    return opts.required ? { ok: false, code: 'validation.required' } : { ok: true, value: '' }
  }
  if (typeof raw !== 'string') return { ok: false, code: 'validation.invalid_type' }
  const value = raw.trim()
  if (value === '') {
    return opts.required ? { ok: false, code: 'validation.required' } : { ok: true, value: '' }
  }
  if (value.length > max) return { ok: false, code: 'validation.max_length' }
  if (hasControlCharacter(value, opts.multiline === true)) {
    return { ok: false, code: 'validation.invalid_format' }
  }
  return { ok: true, value }
}

function wholeNumber(raw: unknown, min: number, max: number): raw is number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= min && raw <= max
}

// ── Contact fields shared by a lead and a billing contact ─────────────────────────────────────────

/** A phone number as people type it: digits, an optional leading `+`, spaces, dots, dashes. */
const PHONE = /^[+0-9][0-9 .()-]{5,19}$/
/** Deliberately loose: one `@`, a dot after it, no space. The operator answers it, nothing parses it. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const CONTACT_NAME_MAX = 120
export const EMAIL_MAX = 254

function phone(raw: unknown, required: boolean): TextCheck {
  const checked = text(raw, 20, { required })
  if (!checked.ok || checked.value === '') return checked
  return PHONE.test(checked.value) ? checked : { ok: false, code: 'validation.invalid_format' }
}

function email(raw: unknown, required: boolean): TextCheck {
  const checked = text(raw, EMAIL_MAX, { required })
  if (!checked.ok || checked.value === '') return checked
  return EMAIL.test(checked.value) ? checked : { ok: false, code: 'validation.invalid_format' }
}

// ── Offers ────────────────────────────────────────────────────────────────────────────────────────

/** A plan's id is a slug the operator chooses once (`cabinet`, `centre-de-sante`) and never changes. */
export const PLAN_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,39}$/
export const PLAN_NAME_MAX = 80
export const PLAN_TAGLINE_MAX = 200
/** The `integer` column's range, far above any monthly price in any currency's minor unit. */
export const PLAN_PRICE_MAX = 2_000_000_000
export const PLAN_PRACTITIONERS_MAX = 10_000
export const PLAN_SMS_MAX = 1_000_000
const CURRENCY = /^[A-Z]{3}$/

export function isPlanId(raw: unknown): raw is string {
  return typeof raw === 'string' && PLAN_ID_PATTERN.test(raw)
}

/** What the operator edits on a plan. */
export interface PlanFields {
  name: string
  /** One line under the name on the public page; may be empty. */
  tagline: string
  /** ISO 4217 code. */
  currency: string
  /**
   * The monthly price in the currency's minor unit as ISO 4217 defines it — XOF has none, so
   * `25000` is 25 000 FCFA; EUR has two, so `2500` is 25,00 €. See {@link formatPlanPrice}.
   */
  monthlyPrice: number
  /** The price of a year paid at once, in the same unit, or `null` when no yearly price is offered. */
  yearlyPrice: number | null
  /** How many clinician accounts the offer covers; `null` = no limit. Shown, never enforced. */
  maxPractitioners: number | null
  /** Text messages included each month. */
  smsPerMonth: number
  /** The optional modules the offer includes (a subset of {@link SELLABLE_MODULE_IDS}). */
  modules: ModuleId[]
  /** Drawn forward on the public page ("the one most clinics take"). */
  highlighted: boolean
  /** Ascending order on the public page and in the console. */
  sortOrder: number
  /** Published on the public page and offered for new contracts. */
  active: boolean
}

export interface Plan extends PlanFields {
  id: string
}

/** A plan as the console lists it, with how many facilities (not deleted) hold it. */
export interface PlatformPlan extends Plan {
  siteCount: number
}

/** What anyone may read about an active plan (`GET /api/v1/plans`). */
export type PublicPlan = Omit<Plan, 'active' | 'sortOrder'>

export interface PublicPlansResponse {
  plans: PublicPlan[]
}

export interface PlatformPlansResponse {
  plans: PlatformPlan[]
}

/**
 * The body of `POST /platform/plans` (with `id`) and `PUT /platform/plans/:planId` (without — the
 * id is the path's). Every field is required except `tagline` (empty when absent), `yearlyPrice`
 * and `maxPractitioners` (`null` when absent), `currency` (`XOF`) and the flags.
 */
export function validatePlanFields(raw: unknown): Result<PlanFields> {
  if (!isPlainObject(raw)) return fail('body', 'validation.invalid_type')
  const name = text(raw.name, PLAN_NAME_MAX, { required: true })
  if (!name.ok) return fail('name', name.code)
  const tagline = text(raw.tagline, PLAN_TAGLINE_MAX, { required: false })
  if (!tagline.ok) return fail('tagline', tagline.code)
  const currency = raw.currency === undefined ? 'XOF' : raw.currency
  if (typeof currency !== 'string' || !CURRENCY.test(currency)) {
    return fail('currency', 'validation.invalid_format')
  }
  if (!wholeNumber(raw.monthlyPrice, 0, PLAN_PRICE_MAX)) {
    return fail('monthlyPrice', 'validation.invalid_integer')
  }
  const yearlyPrice = raw.yearlyPrice ?? null
  if (yearlyPrice !== null && !wholeNumber(yearlyPrice, 0, PLAN_PRICE_MAX)) {
    return fail('yearlyPrice', 'validation.invalid_integer')
  }
  const maxPractitioners = raw.maxPractitioners ?? null
  if (maxPractitioners !== null && !wholeNumber(maxPractitioners, 1, PLAN_PRACTITIONERS_MAX)) {
    return fail('maxPractitioners', 'validation.invalid_integer')
  }
  if (!wholeNumber(raw.smsPerMonth, 0, PLAN_SMS_MAX)) {
    return fail('smsPerMonth', 'validation.invalid_integer')
  }
  if (!Array.isArray(raw.modules)) return fail('modules', 'validation.invalid_type')
  const modules: ModuleId[] = []
  for (const id of raw.modules) {
    const sellable = SELLABLE_MODULE_IDS.find((m) => m === id)
    if (!sellable) return fail('modules', 'validation.unknown_value')
    if (!modules.includes(sellable)) modules.push(sellable)
  }
  const chosen = SELLABLE_MODULE_IDS.filter((id) => modules.includes(id))
  const dependency = moduleDependencyField(Object.fromEntries(chosen.map((id) => [id, true])))
  if (dependency) return fail('modules', 'validation.unknown_value')
  for (const flag of ['highlighted', 'active'] as const) {
    if (raw[flag] !== undefined && typeof raw[flag] !== 'boolean') {
      return fail(flag, 'validation.invalid_type')
    }
  }
  const sortOrder = raw.sortOrder ?? 0
  if (!wholeNumber(sortOrder, -10_000, 10_000)) return fail('sortOrder', 'validation.invalid_integer')
  return {
    ok: true,
    value: {
      name: name.value,
      tagline: tagline.value,
      currency,
      monthlyPrice: raw.monthlyPrice,
      yearlyPrice,
      maxPractitioners,
      smsPerMonth: raw.smsPerMonth,
      modules: chosen,
      highlighted: raw.highlighted === true,
      sortOrder,
      active: raw.active !== false,
    },
  }
}

/** The body of `POST /platform/plans`: the fields plus the slug the plan keeps for life. */
export function validateNewPlan(raw: unknown): Result<Plan> {
  if (!isPlainObject(raw)) return fail('body', 'validation.invalid_type')
  if (!isPlanId(raw.id)) return fail('id', 'validation.invalid_format')
  const fields = validatePlanFields(raw)
  if (!fields.ok) return fields
  return { ok: true, value: { id: raw.id, ...fields.value } }
}

/** How many decimals a currency's minor unit has (ISO 4217): 0 for XOF, 2 for EUR. */
export function currencyDigits(currency: string): number {
  try {
    const { maximumFractionDigits } = new Intl.NumberFormat('en', {
      style: 'currency',
      currency,
    }).resolvedOptions()
    return maximumFractionDigits ?? 0
  } catch {
    return 0
  }
}

/** A price in minor units, written for a reader of `locale` (`25 000 F CFA`, `25,00 €`). */
export function formatPlanPrice(amount: number, currency: string, locale: string): string {
  const digits = currencyDigits(currency)
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amount / 10 ** digits)
}

// ── A customer's subscription (on the site row) ──────────────────────────────────────────────────

/** Who the operator invoices and calls about the contract; empty strings when unset. */
export interface BillingContact {
  name: string
  phone: string
  email: string
}

/** The contract the operator records on a facility (`PUT /platform/sites/:siteId/subscription`). */
export interface SiteSubscription {
  planId: string | null
  /** Last day of the trial, `YYYY-MM-DD`, or `null`. */
  trialEndsOn: string | null
  /** Last day paid for, `YYYY-MM-DD`, or `null`. */
  paidUntil: string | null
  billingContact: BillingContact
}

function optionalDate(raw: unknown): raw is string | null | undefined {
  return raw === undefined || raw === null || (typeof raw === 'string' && isIsoDate(raw))
}

export function validateSiteSubscription(raw: unknown): Result<SiteSubscription> {
  if (!isPlainObject(raw)) return fail('body', 'validation.invalid_type')
  const planId = raw.planId ?? null
  if (planId !== null && !isPlanId(planId)) return fail('planId', 'validation.invalid_format')
  if (!optionalDate(raw.trialEndsOn)) return fail('trialEndsOn', 'validation.invalid_format')
  if (!optionalDate(raw.paidUntil)) return fail('paidUntil', 'validation.invalid_format')
  const contact = raw.billingContact ?? {}
  if (!isPlainObject(contact)) return fail('billingContact', 'validation.invalid_type')
  const name = text(contact.name, CONTACT_NAME_MAX, { required: false })
  if (!name.ok) return fail('billingContact.name', name.code)
  const tel = phone(contact.phone, false)
  if (!tel.ok) return fail('billingContact.phone', tel.code)
  const mail = email(contact.email, false)
  if (!mail.ok) return fail('billingContact.email', mail.code)
  return {
    ok: true,
    value: {
      planId,
      trialEndsOn: raw.trialEndsOn ?? null,
      paidUntil: raw.paidUntil ?? null,
      billingContact: { name: name.value, phone: tel.value, email: mail.value },
    },
  }
}

/** Contract standing on `today` — display only, never a gate. Last paid day still counts as paid. */
export type SubscriptionState =
  | { kind: 'paid'; until: string }
  | { kind: 'trial'; until: string }
  | { kind: 'overdue'; since: string }
  | { kind: 'trial-ended'; since: string }
  | { kind: 'none' }

export function subscriptionState(
  subscription: Pick<SiteSubscription, 'trialEndsOn' | 'paidUntil'>,
  today: string,
): SubscriptionState {
  const { paidUntil, trialEndsOn } = subscription
  if (paidUntil !== null && paidUntil >= today) return { kind: 'paid', until: paidUntil }
  if (trialEndsOn !== null && trialEndsOn >= today) return { kind: 'trial', until: trialEndsOn }
  if (paidUntil !== null) return { kind: 'overdue', since: paidUntil }
  if (trialEndsOn !== null) return { kind: 'trial-ended', since: trialEndsOn }
  return { kind: 'none' }
}

/** A facility's new name (`PATCH /platform/sites/:siteId` with `name`). The code prefix never moves. */
export const SITE_NAME_MAX = 120

export function validateSiteName(raw: unknown): Result<string> {
  const name = text(raw, SITE_NAME_MAX, { required: true })
  return name.ok ? { ok: true, value: name.value } : fail('name', name.code)
}

/** `GET /facility/subscription` — shown, never enforced (no mid-day lockout). */
export interface FacilitySubscriptionResponse {
  plan: PublicPlan | null
  trialEndsOn: string | null
  paidUntil: string | null
  billingContact: BillingContact
  smsBalance: number
  /** Active accounts whose role writes clinical records, against the offer's limit. */
  clinicians: { active: number; limit: number | null }
  serverTime: string
}

// ── Demo requests (leads) ─────────────────────────────────────────────────────────────────────────

export const LEAD_STATUSES = ['new', 'contacted', 'converted', 'declined'] as const
export type LeadStatus = (typeof LEAD_STATUSES)[number]

export function isLeadStatus(raw: unknown): raw is LeadStatus {
  return typeof raw === 'string' && (LEAD_STATUSES as readonly string[]).includes(raw)
}

export const LEAD_FACILITY_MAX = 120
export const LEAD_PLACE_MAX = 80
export const LEAD_MESSAGE_MAX = 1000
export const LEAD_PRACTITIONERS_MAX = 10_000
/** Honeypot field name — filled by bots; server pretends to accept. */
export const LEAD_HONEYPOT_FIELD = 'website'

/** What a prospect sends from the professional page (`POST /api/v1/leads`). */
export interface LeadRequest {
  facilityName: string
  contactName: string
  phone: string
  /** `''` when not given. */
  email: string
  city: string
  /** `''` when not given. */
  country: string
  practitionerCount: number | null
  /** The offer the prospect looked at, or `null`. */
  planId: string | null
  /** `''` when not given. */
  message: string
}

export type ParsedLeadRequest =
  { ok: true; trap: true } | { ok: true; trap: false; value: LeadRequest } | Rejection

/** Read a demo request strictly; a filled trap field short-circuits everything else. */
export function parseLeadRequest(raw: unknown): ParsedLeadRequest {
  if (!isPlainObject(raw)) return fail('body', 'validation.invalid_type')
  const trap = raw[LEAD_HONEYPOT_FIELD]
  if (typeof trap === 'string' && trap.trim() !== '') return { ok: true, trap: true }
  const facilityName = text(raw.facilityName, LEAD_FACILITY_MAX, { required: true })
  if (!facilityName.ok) return fail('facilityName', facilityName.code)
  const contactName = text(raw.contactName, CONTACT_NAME_MAX, { required: true })
  if (!contactName.ok) return fail('contactName', contactName.code)
  const tel = phone(raw.phone, true)
  if (!tel.ok) return fail('phone', tel.code)
  const mail = email(raw.email, false)
  if (!mail.ok) return fail('email', mail.code)
  const city = text(raw.city, LEAD_PLACE_MAX, { required: true })
  if (!city.ok) return fail('city', city.code)
  const country = text(raw.country, LEAD_PLACE_MAX, { required: false })
  if (!country.ok) return fail('country', country.code)
  const practitionerCount = raw.practitionerCount ?? null
  if (practitionerCount !== null && !wholeNumber(practitionerCount, 1, LEAD_PRACTITIONERS_MAX)) {
    return fail('practitionerCount', 'validation.invalid_integer')
  }
  const planId = raw.planId === '' ? null : (raw.planId ?? null)
  if (planId !== null && !isPlanId(planId)) return fail('planId', 'validation.invalid_format')
  const message = text(raw.message, LEAD_MESSAGE_MAX, { required: false, multiline: true })
  if (!message.ok) return fail('message', message.code)
  return {
    ok: true,
    trap: false,
    value: {
      facilityName: facilityName.value,
      contactName: contactName.value,
      phone: tel.value,
      email: mail.value,
      city: city.value,
      country: country.value,
      practitionerCount,
      planId,
      message: message.value,
    },
  }
}

/** A demo request as the operator's console lists it. */
export interface SalesLead extends LeadRequest {
  id: string
  status: LeadStatus
  /** The facility created from this request, once converted. */
  siteId: string | null
  createdAt: string
  updatedAt: string
}

export interface SalesLeadsResponse {
  leads: SalesLead[]
}

/** The body of `PATCH /platform/leads/:leadId`. */
export function validateLeadStatusUpdate(raw: unknown): Result<{ status: LeadStatus }> {
  if (!isPlainObject(raw)) return fail('body', 'validation.invalid_type')
  if (!isLeadStatus(raw.status)) return fail('status', 'validation.unknown_value')
  return { ok: true, value: { status: raw.status } }
}
