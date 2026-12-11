/**
 * Commercial control plane: published offers, facility contracts, demo requests.
 * `plans` / `sales_leads` / contract columns of `sites` carry no tenant data and no forced RLS;
 * facility counters (SMS credit, clinician accounts) are read under the tenant transaction.
 * Nothing here refuses clinical work — expired trial or practitioner limits are shown only.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  ROLE_PERMISSIONS,
  type BillingContact,
  type FacilitySubscriptionResponse,
  type LeadRequest,
  type LeadStatus,
  type ModuleId,
  type Plan,
  type PlanFields,
  type PlatformPlan,
  type ProblemCode,
  type PublicPlan,
  type Role,
  type SalesLead,
  type SiteSubscription,
} from '@kenelafia/api-contract'
import { isForeignKeyViolation, isUniqueViolation, withTenant, withTransaction } from '../db/db.js'
import { writePlatformAudit } from '../platform/audit.js'

type Fail = { ok: false; code: ProblemCode }

interface PlanRow {
  id: string
  name: string
  tagline: string
  currency: string
  monthly_price: number
  yearly_price: number | null
  max_practitioners: number | null
  sms_per_month: number
  modules: string[]
  highlighted: boolean
  sort_order: number
  active: boolean
}

const PLAN_COLUMNS = `p.id, p.name, p.tagline, p.currency, p.monthly_price, p.yearly_price,
  p.max_practitioners, p.sms_per_month, p.modules, p.highlighted, p.sort_order, p.active`

function planOf(row: PlanRow): Plan {
  return {
    id: row.id,
    name: row.name,
    tagline: row.tagline,
    currency: row.currency,
    monthlyPrice: row.monthly_price,
    yearlyPrice: row.yearly_price,
    maxPractitioners: row.max_practitioners,
    smsPerMonth: row.sms_per_month,
    modules: row.modules as ModuleId[],
    highlighted: row.highlighted,
    sortOrder: row.sort_order,
    active: row.active,
  }
}

function publicPlanOf(row: PlanRow): PublicPlan {
  const { active: _active, sortOrder: _sortOrder, ...shown } = planOf(row)
  return shown
}

/** Active offers in the operator's order. */
export async function listPublicPlans(pool: pg.Pool): Promise<PublicPlan[]> {
  const { rows } = await pool.query<PlanRow>(
    `SELECT ${PLAN_COLUMNS} FROM plans p WHERE p.active ORDER BY p.sort_order, p.monthly_price, p.id`,
  )
  return rows.map(publicPlanOf)
}

/** Every offer for the console, with how many non-deleted facilities hold each. */
export async function listPlatformPlans(pool: pg.Pool): Promise<PlatformPlan[]> {
  const { rows } = await pool.query<PlanRow & { site_count: number }>(
    `SELECT ${PLAN_COLUMNS},
            (SELECT count(*)::int FROM sites s WHERE s.plan_id = p.id AND s.status != 'deleted')
              AS site_count
       FROM plans p
      ORDER BY p.sort_order, p.monthly_price, p.id`,
  )
  return rows.map((row) => ({ ...planOf(row), siteCount: row.site_count }))
}

function planValues(fields: PlanFields): unknown[] {
  return [
    fields.name,
    fields.tagline,
    fields.currency,
    fields.monthlyPrice,
    fields.yearlyPrice,
    fields.maxPractitioners,
    fields.smsPerMonth,
    fields.modules,
    fields.highlighted,
    fields.sortOrder,
    fields.active,
  ]
}

export async function createPlan(
  pool: pg.Pool,
  plan: Plan,
  operatorId: string,
): Promise<{ ok: true; plan: Plan } | Fail> {
  try {
    const row = await withTransaction(pool, async (client) => {
      const { rows } = await client.query<PlanRow>(
        `INSERT INTO plans AS p (id, name, tagline, currency, monthly_price, yearly_price,
                                 max_practitioners, sms_per_month, modules, highlighted, sort_order, active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING ${PLAN_COLUMNS}`,
        [plan.id, ...planValues(plan)],
      )
      await writePlatformAudit(client, operatorId, 'plan.create', null, { planId: plan.id })
      return rows[0]
    })
    return { ok: true, plan: planOf(row) }
  } catch (err) {
    if (isUniqueViolation(err, 'plans_pkey')) return { ok: false, code: 'plan.id_taken' }
    throw err
  }
}

export async function updatePlan(
  pool: pg.Pool,
  planId: string,
  fields: PlanFields,
  operatorId: string,
): Promise<{ ok: true; plan: Plan } | Fail> {
  const row = await withTransaction(pool, async (client) => {
    const { rows } = await client.query<PlanRow>(
      `UPDATE plans AS p
          SET name = $2, tagline = $3, currency = $4, monthly_price = $5, yearly_price = $6,
              max_practitioners = $7, sms_per_month = $8, modules = $9, highlighted = $10,
              sort_order = $11, active = $12, updated_at = now()
        WHERE p.id = $1
        RETURNING ${PLAN_COLUMNS}`,
      [planId, ...planValues(fields)],
    )
    if (!rows[0]) return undefined
    await writePlatformAudit(client, operatorId, 'plan.update', null, { planId })
    return rows[0]
  })
  return row ? { ok: true, plan: planOf(row) } : { ok: false, code: 'plan.not_found' }
}

/**
 * Delete an offer no facility holds. One held by any site — even deleted — is refused by the FK;
 * the operator deactivates instead.
 */
export async function deletePlan(
  pool: pg.Pool,
  planId: string,
  operatorId: string,
): Promise<{ ok: true } | Fail> {
  try {
    const deleted = await withTransaction(pool, async (client) => {
      const res = await client.query('DELETE FROM plans WHERE id = $1', [planId])
      if (res.rowCount === 0) return false
      await writePlatformAudit(client, operatorId, 'plan.delete', null, { planId })
      return true
    })
    return deleted ? { ok: true } : { ok: false, code: 'plan.not_found' }
  } catch (err) {
    if (isForeignKeyViolation(err, 'sites_plan_id_fkey')) return { ok: false, code: 'plan.in_use' }
    throw err
  }
}

/**
 * Write a facility's contract on an open transaction (create-site pilot path). Locks the plan
 * (`FOR KEY SHARE`) so a concurrent delete cannot leave the facility pointing at nothing.
 */
export async function writeSiteSubscription(
  client: pg.PoolClient,
  siteId: string,
  subscription: SiteSubscription,
  operatorId: string,
): Promise<{ ok: true } | Fail> {
  if (subscription.planId !== null) {
    const plan = await client.query('SELECT 1 FROM plans WHERE id = $1 FOR KEY SHARE', [
      subscription.planId,
    ])
    if (plan.rowCount === 0) return { ok: false, code: 'plan.not_found' }
  }
  const contact = subscription.billingContact
  const updated = await client.query(
    `UPDATE sites
        SET plan_id = $2, trial_ends_on = $3, paid_until = $4,
            billing_name = $5, billing_phone = $6, billing_email = $7
      WHERE id = $1 AND status != 'deleted'
      RETURNING id`,
    [
      siteId,
      subscription.planId,
      subscription.trialEndsOn,
      subscription.paidUntil,
      contact.name,
      contact.phone,
      contact.email,
    ],
  )
  if (updated.rowCount === 0) return { ok: false, code: 'site.not_found' }
  await writePlatformAudit(client, operatorId, 'site.subscription', siteId, {
    planId: subscription.planId,
    trialEndsOn: subscription.trialEndsOn,
    paidUntil: subscription.paidUntil,
  })
  return { ok: true }
}

/** Operator records a facility's contract (terms only in the journal, not billing contact details). */
export async function setSiteSubscription(
  pool: pg.Pool,
  siteId: string,
  subscription: SiteSubscription,
  operatorId: string,
): Promise<{ ok: true } | Fail> {
  return withTransaction(pool, (client) =>
    writeSiteSubscription(client, siteId, subscription, operatorId),
  )
}

export const SUBSCRIPTION_COLUMNS = `s.plan_id, s.trial_ends_on::text AS trial_ends_on,
  s.paid_until::text AS paid_until, s.billing_name, s.billing_phone, s.billing_email`

export interface SubscriptionRow {
  plan_id: string | null
  trial_ends_on: string | null
  paid_until: string | null
  billing_name: string
  billing_phone: string
  billing_email: string
}

export function subscriptionOf(row: SubscriptionRow): SiteSubscription {
  return {
    planId: row.plan_id,
    trialEndsOn: row.trial_ends_on,
    paidUntil: row.paid_until,
    billingContact: billingContactOf(row),
  }
}

function billingContactOf(row: SubscriptionRow): BillingContact {
  return { name: row.billing_name, phone: row.billing_phone, email: row.billing_email }
}

/**
 * Roles that count against a plan's practitioner limit: those with `clinical:write`, derived from
 * ROLE_PERMISSIONS so a new clinical role counts without an edit here.
 */
const CLINICIAN_ROLES: readonly Role[] = (Object.keys(ROLE_PERMISSIONS) as Role[]).filter((role) =>
  ROLE_PERMISSIONS[role].includes('clinical:write'),
)

/**
 * Administrator view of their contract. Offer is shown even after the operator stops selling it —
 * the contract keeps its terms.
 */
export async function facilitySubscription(
  pool: pg.Pool,
  siteId: string,
): Promise<FacilitySubscriptionResponse | null> {
  const { rows } = await pool.query<SubscriptionRow & Partial<PlanRow> & { has_plan: boolean }>(
    `SELECT ${SUBSCRIPTION_COLUMNS}, (p.id IS NOT NULL) AS has_plan, ${PLAN_COLUMNS}
       FROM sites s
       LEFT JOIN plans p ON p.id = s.plan_id
      WHERE s.id = $1 AND s.status != 'deleted'`,
    [siteId],
  )
  const row = rows[0]
  if (!row) return null
  const counters = await withTenant(pool, siteId, async (client) => {
    const { rows: counts } = await client.query<{ sms: number; clinicians: number }>(
      `SELECT (SELECT COALESCE(SUM(delta), 0) FROM sms_credit_ledger WHERE site_id = $1)::int AS sms,
              (SELECT count(*) FROM facility_users
                WHERE site_id = $1 AND deactivated_at IS NULL AND role = ANY($2::text[]))::int
                AS clinicians`,
      [siteId, CLINICIAN_ROLES],
    )
    return counts[0]
  })
  const plan = row.has_plan ? publicPlanOf(row as PlanRow) : null
  const subscription = subscriptionOf(row)
  return {
    plan,
    trialEndsOn: subscription.trialEndsOn,
    paidUntil: subscription.paidUntil,
    billingContact: subscription.billingContact,
    smsBalance: counters?.sms ?? 0,
    clinicians: { active: counters?.clinicians ?? 0, limit: plan?.maxPractitioners ?? null },
    serverTime: new Date().toISOString(),
  }
}

/**
 * Store a prospect's request. Keep the looked-at offer only when it still names a live plan —
 * never refuse for an offer withdrawn since the page loaded.
 */
export async function recordLead(pool: pg.Pool, lead: LeadRequest): Promise<void> {
  await pool.query(
    `INSERT INTO sales_leads (id, facility_name, contact_name, phone, email, city, country,
                              practitioner_count, plan_id, message)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, (SELECT id FROM plans WHERE id = $9), $10)`,
    [
      randomUUID(),
      lead.facilityName,
      lead.contactName,
      lead.phone,
      lead.email,
      lead.city,
      lead.country,
      lead.practitionerCount,
      lead.planId,
      lead.message,
    ],
  )
}

interface LeadRow {
  id: string
  facility_name: string
  contact_name: string
  phone: string
  email: string
  city: string
  country: string
  practitioner_count: number | null
  plan_id: string | null
  message: string
  status: LeadStatus
  site_id: string | null
  created_at: Date
  updated_at: Date
}

const LEAD_COLUMNS = `id, facility_name, contact_name, phone, email, city, country, practitioner_count,
  plan_id, message, status, site_id, created_at, updated_at`

function leadOf(row: LeadRow): SalesLead {
  return {
    id: row.id,
    facilityName: row.facility_name,
    contactName: row.contact_name,
    phone: row.phone,
    email: row.email,
    city: row.city,
    country: row.country,
    practitionerCount: row.practitioner_count,
    planId: row.plan_id,
    message: row.message,
    status: row.status,
    siteId: row.site_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }
}

/**
 * Newest first, optionally filtered. Unpaged on purpose: purge bounds the table, and a capped list
 * would hide the oldest open request from the operator.
 */
export async function listLeads(pool: pg.Pool, status: LeadStatus | null): Promise<SalesLead[]> {
  const { rows } = await pool.query<LeadRow>(
    `SELECT ${LEAD_COLUMNS} FROM sales_leads
      WHERE ($1::text IS NULL OR status = $1)
      ORDER BY created_at DESC, id`,
    [status],
  )
  return rows.map(leadOf)
}

export async function setLeadStatus(
  pool: pg.Pool,
  leadId: string,
  status: LeadStatus,
  operatorId: string,
): Promise<{ ok: true; lead: SalesLead } | Fail> {
  const row = await withTransaction(pool, async (client) => {
    const { rows } = await client.query<LeadRow>(
      `UPDATE sales_leads SET status = $2, updated_at = now() WHERE id = $1 RETURNING ${LEAD_COLUMNS}`,
      [leadId, status],
    )
    if (!rows[0]) return undefined
    await writePlatformAudit(client, operatorId, 'lead.status', rows[0].site_id, { leadId, status })
    return rows[0]
  })
  return row ? { ok: true, lead: leadOf(row) } : { ok: false, code: 'lead.not_found' }
}

/**
 * Inside create-site: mark the request converted and copy contact/offer onto the facility contract.
 * `false` when unknown or already converted — caller rolls the creation back.
 */
export async function convertLead(
  client: pg.PoolClient,
  leadId: string,
  siteId: string,
): Promise<boolean> {
  const { rows } = await client.query<{
    contact_name: string
    phone: string
    email: string
    plan_id: string | null
  }>(
    `UPDATE sales_leads SET status = 'converted', site_id = $2, updated_at = now()
      WHERE id = $1 AND site_id IS NULL
      RETURNING contact_name, phone, email, plan_id`,
    [leadId, siteId],
  )
  const lead = rows[0]
  if (!lead) return false
  await client.query(
    `UPDATE sites
        SET billing_name = $2, billing_phone = $3, billing_email = $4,
            plan_id = (SELECT id FROM plans WHERE id = $5)
      WHERE id = $1`,
    [siteId, lead.contact_name, lead.phone, lead.email, lead.plan_id],
  )
  return true
}

/** Converted or declined: kept this long after last change. */
const CLOSED_LEAD_RETENTION_DAYS = 180
/** Still open: kept this long after last change. */
const OPEN_LEAD_RETENTION_DAYS = 365

/**
 * Delete requests past their window. Contact serves the sale; a converted facility keeps its own
 * billing contact on its row.
 */
export async function purgeOldLeads(pool: pg.Pool, now: Date): Promise<number> {
  const res = await pool.query(
    `DELETE FROM sales_leads
      WHERE (status IN ('converted', 'declined')
             AND updated_at < $1::timestamptz - make_interval(days => $2))
         OR (status IN ('new', 'contacted')
             AND updated_at < $1::timestamptz - make_interval(days => $3))`,
    [now.toISOString(), CLOSED_LEAD_RETENTION_DAYS, OPEN_LEAD_RETENTION_DAYS],
  )
  return res.rowCount ?? 0
}
