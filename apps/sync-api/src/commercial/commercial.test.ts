/**
 * Commercial routes end-to-end: public plans/leads, operator console, facility contract read.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type {
  CreateSiteResponse,
  FacilitySubscriptionResponse,
  ListSitesResponse,
  PlatformLoginResponse,
  PlatformPlansResponse,
  PublicPlansResponse,
  SalesLeadsResponse,
} from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { PERSON_SESSION_HEADER } from '../auth/personSession.js'
import { withTenant } from '../db/db.js'
import { bookingReadRateLimiter, leadRateLimiter, loginRateLimiter } from '../runtime/rateLimit.js'
import {
  bindDeviceToRole,
  openTestPool,
  seedFacilityAccount,
  seedSignedInSite,
} from '../sync/testHelpers.js'
import { purgeOldLeads } from './service.js'

const OPERATOR = { username: 'platform', password: 'test-platform-pass-min16' }

let pool: pg.Pool
let token: string

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

// Limiters are process-wide: reset so order of tests cannot starve a later case.
beforeEach(async () => {
  loginRateLimiter.reset()
  leadRateLimiter.reset()
  bookingReadRateLimiter.reset()
  const res = await request('POST', '/api/v1/platform/login', OPERATOR)
  expect(res.status).toBe(200)
  token = ((await res.json()) as PlatformLoginResponse).token
})

function request(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return Promise.resolve(
    createApp(pool).request(path, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
}

const platform = (method: string, path: string, body?: unknown) =>
  request(method, `/api/v1/platform${path}`, body, { Authorization: `Bearer ${token}` })

const slug = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`

function planBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Centre de santé',
    tagline: 'Jusqu’à dix soignants',
    currency: 'XOF',
    monthlyPrice: 60_000,
    yearlyPrice: 600_000,
    maxPractitioners: 10,
    smsPerMonth: 500,
    modules: ['record', 'pharmacy'],
    highlighted: false,
    sortOrder: 5,
    active: true,
    ...over,
  }
}

async function createPlan(over: Record<string, unknown> = {}): Promise<string> {
  const id = (over.id as string | undefined) ?? slug('plan')
  const res = await platform('POST', '/plans', planBody({ ...over, id }))
  expect(res.status).toBe(201)
  return id
}

function leadBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    facilityName: slug('Cabinet Horizon'),
    contactName: 'Awa Diallo',
    phone: '+223 00 70 00 00',
    email: 'awa@example.org',
    city: 'Ségou',
    country: 'Mali',
    practitionerCount: 3,
    message: 'Une démonstration mardi.',
    ...over,
  }
}

async function journal(action: string): Promise<{ site_id: string | null; detail: unknown }[]> {
  const { rows } = await pool.query<{ site_id: string | null; detail: unknown }>(
    'SELECT site_id, detail FROM platform_audit_log WHERE action = $1 ORDER BY at',
    [action],
  )
  return rows
}

async function leadsNamed(facilityName: string) {
  const { rows } = await pool.query<{
    id: string
    status: string
    plan_id: string | null
    site_id: string | null
  }>('SELECT id, status, plan_id, site_id FROM sales_leads WHERE facility_name = $1', [facilityName])
  return rows
}

async function summaryOf(siteId: string) {
  const res = await platform('GET', '/sites')
  expect(res.status).toBe(200)
  return ((await res.json()) as ListSitesResponse).sites.find((s) => s.siteId === siteId)
}

describe('the public price list', () => {
  it('lists the active offers only, in the operator’s order, without their console fields, cacheable', async () => {
    const second = await createPlan({ sortOrder: -900, name: 'Second' })
    const first = await createPlan({
      sortOrder: -901,
      name: 'First',
      modules: ['record', 'research', 'pharmacy'],
    })
    const hidden = await createPlan({ sortOrder: -902, active: false })

    const res = await request('GET', '/api/v1/plans')

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('public, max-age=300')
    const plans = ((await res.json()) as PublicPlansResponse).plans
    const ids = plans.map((p) => p.id)
    expect(ids.indexOf(first)).toBeLessThan(ids.indexOf(second))
    expect(ids).not.toContain(hidden)
    expect(plans.find((p) => p.id === first)).toEqual({
      id: first,
      name: 'First',
      tagline: 'Jusqu’à dix soignants',
      currency: 'XOF',
      monthlyPrice: 60_000,
      yearlyPrice: 600_000,
      maxPractitioners: 10,
      smsPerMonth: 500,
      modules: ['record', 'pharmacy', 'research'],
      highlighted: false,
    })
  })

  it('refuses a caller past its per-address budget', async () => {
    const headers = { 'X-Forwarded-For': '198.51.100.20' }
    for (let i = 0; i < 60; i += 1) {
      expect((await request('GET', '/api/v1/plans', undefined, headers)).status).toBe(200)
    }
    const res = await request('GET', '/api/v1/plans', undefined, headers)
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBeTruthy()
  })
})

describe('the operator’s offers', () => {
  it('creates an offer, lists it with no facility on it, and journals it', async () => {
    const id = await createPlan()

    const res = await platform('GET', '/plans')
    const listed = ((await res.json()) as PlatformPlansResponse).plans.find((p) => p.id === id)

    expect(listed).toMatchObject({ id, monthlyPrice: 60_000, active: true, sortOrder: 5, siteCount: 0 })
    expect(
      (await journal('plan.create')).some((r) => (r.detail as { planId?: string }).planId === id),
    ).toBe(true)
  })

  it('refuses a second offer under a taken id and keeps the first as it was', async () => {
    const id = await createPlan({ monthlyPrice: 1_000 })

    const res = await platform('POST', '/plans', planBody({ id, monthlyPrice: 9_999 }))

    expect(res.status).toBe(409)
    expect(((await res.json()) as { code: string }).code).toBe('plan.id_taken')
    const { rows } = await pool.query<{ monthly_price: number }>(
      'SELECT monthly_price FROM plans WHERE id = $1',
      [id],
    )
    expect(rows).toEqual([{ monthly_price: 1_000 }])
  })

  it('names the field of an offer it cannot store', async () => {
    const id = slug('plan')
    const res = await platform('POST', '/plans', planBody({ id, modules: ['pharmacy'] }))

    expect(res.status).toBe(400)
    expect(((await res.json()) as { errors: unknown[] }).errors).toEqual([
      { field: 'modules', code: 'validation.unknown_value' },
    ])
    expect((await pool.query('SELECT 1 FROM plans WHERE id = $1', [id])).rowCount).toBe(0)
  })

  it('edits an offer in place, and answers not found for one it does not have', async () => {
    const id = await createPlan()

    const res = await platform(
      'PUT',
      `/plans/${id}`,
      planBody({ name: 'Centre Plus', active: false, monthlyPrice: 70_000 }),
    )

    expect(res.status).toBe(200)
    const { rows } = await pool.query('SELECT name, active, monthly_price FROM plans WHERE id = $1', [
      id,
    ])
    expect(rows).toEqual([{ name: 'Centre Plus', active: false, monthly_price: 70_000 }])
    const missing = await platform('PUT', `/plans/${slug('none')}`, planBody())
    expect(missing.status).toBe(404)
    expect(((await missing.json()) as { code: string }).code).toBe('plan.not_found')
  })

  it('refuses to delete an offer a facility holds, and deletes one nobody holds', async () => {
    const held = await createPlan()
    const free = await createPlan()
    const { siteId } = await seedSignedInSite(pool)
    expect((await platform('PUT', `/sites/${siteId}/subscription`, { planId: held })).status).toBe(200)

    const refused = await platform('DELETE', `/plans/${held}`)
    const deleted = await platform('DELETE', `/plans/${free}`)

    expect(refused.status).toBe(409)
    expect(((await refused.json()) as { code: string }).code).toBe('plan.in_use')
    expect(deleted.status).toBe(200)
    const { rows } = await pool.query<{ id: string }>('SELECT id FROM plans WHERE id = ANY($1)', [
      [held, free],
    ])
    expect(rows.map((r) => r.id)).toEqual([held])
    const listed = ((await (await platform('GET', '/plans')).json()) as PlatformPlansResponse).plans
    expect(listed.find((p) => p.id === held)?.siteCount).toBe(1)
  })

  it('answers no operator session with 401 on every offer act', async () => {
    for (const [method, path] of [
      ['GET', '/api/v1/platform/plans'],
      ['POST', '/api/v1/platform/plans'],
      ['PUT', '/api/v1/platform/plans/cabinet'],
      ['DELETE', '/api/v1/platform/plans/cabinet'],
      ['GET', '/api/v1/platform/leads'],
      ['PATCH', `/api/v1/platform/leads/${randomUUID()}`],
      ['PUT', '/api/v1/platform/sites/x/subscription'],
    ] as const) {
      const body = method === 'GET' ? undefined : {}
      expect((await request(method, path, body)).status, `${method} ${path}`).toBe(401)
    }
  })
})

describe('a facility’s contract', () => {
  it('is recorded by the operator, journalled without the contact’s details, and read by the administrator with credit and clinicians', async () => {
    const planId = await createPlan({ maxPractitioners: 2 })
    const { siteId } = await seedSignedInSite(pool) // two Physician accounts
    const admin = await bindDeviceToRole(pool, siteId, randomUUID(), randomUUID(), 'ItAdmin')
    await seedFacilityAccount(pool, siteId, randomUUID(), 'Cashier') // not a clinician
    const gone = randomUUID()
    await seedFacilityAccount(pool, siteId, gone, 'Nurse')
    await withTenant(pool, siteId, (client) =>
      client.query(
        'UPDATE facility_users SET deactivated_at = now() WHERE site_id = $1 AND user_id = $2',
        [siteId, gone],
      ),
    )
    const contract = {
      planId,
      trialEndsOn: '2026-11-30',
      paidUntil: '2027-10-31',
      billingContact: { name: 'Awa Diallo', phone: '+223 00 70 00 00', email: 'compta@example.org' },
    }

    expect((await platform('PUT', `/sites/${siteId}/subscription`, contract)).status).toBe(200)
    expect((await platform('POST', `/sites/${siteId}/sms-credits`, { amount: 120 })).status).toBe(200)

    const res = await request('GET', '/api/v1/facility/subscription', undefined, {
      Authorization: `Bearer ${admin.token}`,
      [PERSON_SESSION_HEADER]: admin.personSession,
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as FacilitySubscriptionResponse
    expect({ ...body, serverTime: undefined }).toEqual({
      plan: {
        id: planId,
        name: 'Centre de santé',
        tagline: 'Jusqu’à dix soignants',
        currency: 'XOF',
        monthlyPrice: 60_000,
        yearlyPrice: 600_000,
        maxPractitioners: 2,
        smsPerMonth: 500,
        modules: ['record', 'pharmacy'],
        highlighted: false,
      },
      trialEndsOn: '2026-11-30',
      paidUntil: '2027-10-31',
      billingContact: contract.billingContact,
      smsBalance: 120,
      // Clinical writers only: two Physicians + admin; cashier and deactivated nurse excluded.
      clinicians: { active: 3, limit: 2 },
      serverTime: undefined,
    })
    expect((await summaryOf(siteId))?.subscription).toEqual(contract)
    const entry = (await journal('site.subscription')).find((r) => r.site_id === siteId)
    expect(entry?.detail).toEqual({ planId, trialEndsOn: '2026-11-30', paidUntil: '2027-10-31' })
  })

  it('reads as no offer and no limit on a facility without a contract', async () => {
    const { siteId } = await seedSignedInSite(pool)
    const admin = await bindDeviceToRole(pool, siteId, randomUUID(), randomUUID(), 'ItAdmin')

    const res = await request('GET', '/api/v1/facility/subscription', undefined, {
      Authorization: `Bearer ${admin.token}`,
      [PERSON_SESSION_HEADER]: admin.personSession,
    })

    const body = (await res.json()) as FacilitySubscriptionResponse
    expect(body.plan).toBe(null)
    expect(body.clinicians).toEqual({ active: 3, limit: null })
    expect(body.billingContact).toEqual({ name: '', phone: '', email: '' })
  })

  it('refuses an offer the operator does not have, and changes nothing', async () => {
    const planId = await createPlan()
    const { siteId } = await seedSignedInSite(pool)
    expect((await platform('PUT', `/sites/${siteId}/subscription`, { planId })).status).toBe(200)

    const res = await platform('PUT', `/sites/${siteId}/subscription`, {
      planId: slug('ghost'),
      paidUntil: '2030-01-01',
    })

    expect(res.status).toBe(404)
    expect(((await res.json()) as { code: string }).code).toBe('plan.not_found')
    expect((await summaryOf(siteId))?.subscription).toMatchObject({ planId, paidUntil: null })
  })

  it('answers not found for a facility that does not exist', async () => {
    const res = await platform('PUT', `/sites/${slug('nowhere')}/subscription`, {})
    expect(res.status).toBe(404)
    expect(((await res.json()) as { code: string }).code).toBe('site.not_found')
  })
})

describe('renaming a facility and granting it message credit', () => {
  it('renames it, keeps its code prefix, and journals the new name', async () => {
    const { siteId } = await seedSignedInSite(pool)

    const res = await platform('PATCH', `/sites/${siteId}`, { name: '  Clinique du Fleuve ' })

    expect(res.status).toBe(200)
    const { rows } = await pool.query('SELECT name, code_prefix, status FROM sites WHERE id = $1', [
      siteId,
    ])
    expect(rows).toEqual([{ name: 'Clinique du Fleuve', code_prefix: 'CSK', status: 'active' }])
    expect((await journal('site.rename')).find((r) => r.site_id === siteId)?.detail).toEqual({
      name: 'Clinique du Fleuve',
    })
  })

  it('refuses a blank name and any attempt to move the code prefix, and changes nothing', async () => {
    const { siteId } = await seedSignedInSite(pool)

    const blank = await platform('PATCH', `/sites/${siteId}`, { name: '   ' })
    const prefix = await platform('PATCH', `/sites/${siteId}`, { name: 'Autre', codePrefix: 'ZZ' })

    expect(blank.status).toBe(400)
    expect(((await blank.json()) as { errors: unknown[] }).errors).toEqual([
      { field: 'name', code: 'validation.required' },
    ])
    expect(prefix.status).toBe(400)
    expect(((await prefix.json()) as { errors: unknown[] }).errors).toEqual([
      { field: 'codePrefix', code: 'validation.unknown_value' },
    ])
    const { rows } = await pool.query('SELECT name, code_prefix FROM sites WHERE id = $1', [siteId])
    expect(rows).toEqual([{ name: 'CSCOM Test', code_prefix: 'CSK' }])
  })

  it('still sets a status from a body without a name', async () => {
    const { siteId } = await seedSignedInSite(pool)

    expect((await platform('PATCH', `/sites/${siteId}`, { status: 'suspended' })).status).toBe(200)
    expect((await platform('PATCH', `/sites/${siteId}`, {})).status).toBe(400)

    const { rows } = await pool.query('SELECT name, status FROM sites WHERE id = $1', [siteId])
    expect(rows).toEqual([{ name: 'CSCOM Test', status: 'suspended' }])
  })

  it('grants credit with the operator’s note in the journal, and refuses a note it cannot keep', async () => {
    const { siteId } = await seedSignedInSite(pool)

    const granted = await platform('POST', `/sites/${siteId}/sms-credits`, {
      amount: 200,
      note: 'Mobile money réf. 4471',
    })
    const tooLong = await platform('POST', `/sites/${siteId}/sms-credits`, {
      amount: 50,
      note: 'x'.repeat(201),
    })

    expect(granted.status).toBe(200)
    expect(await granted.json()).toEqual({ balance: 200 })
    expect(tooLong.status).toBe(400)
    expect(
      (await journal('site.sms_credit')).filter((r) => r.site_id === siteId).map((r) => r.detail),
    ).toEqual([{ amount: 200, note: 'Mobile money réf. 4471' }])
    expect((await summaryOf(siteId))?.smsBalance).toBe(200)
  })
})

describe('a prospect’s demo request', () => {
  it('is stored as new and listed for the operator, keeping only an offer the operator has', async () => {
    const planId = await createPlan()
    const known = leadBody({ planId })
    const unknown = leadBody({ planId: slug('withdrawn') })

    expect((await request('POST', '/api/v1/leads', known)).status).toBe(201)
    expect((await request('POST', '/api/v1/leads', unknown)).status).toBe(201)

    const res = await platform('GET', '/leads?status=new')
    const leads = ((await res.json()) as SalesLeadsResponse).leads
    expect(leads.find((l) => l.facilityName === known.facilityName)).toMatchObject({
      contactName: 'Awa Diallo',
      phone: '+223 00 70 00 00',
      email: 'awa@example.org',
      city: 'Ségou',
      country: 'Mali',
      practitionerCount: 3,
      planId,
      message: 'Une démonstration mardi.',
      status: 'new',
      siteId: null,
    })
    expect(leads.find((l) => l.facilityName === unknown.facilityName)?.planId).toBe(null)
  })

  it('answers a robot that filled the trap exactly like a person, and stores nothing of it', async () => {
    const trapped = leadBody()
    const person = leadBody()

    const robot = await request('POST', '/api/v1/leads', { ...trapped, website: 'https://spam.example' })
    const human = await request('POST', '/api/v1/leads', { ...person, website: '' })

    expect(robot.status).toBe(201)
    expect(await robot.json()).toEqual(await human.json())
    expect(await leadsNamed(person.facilityName as string)).toHaveLength(1)
    expect(await leadsNamed(trapped.facilityName as string)).toEqual([])
  })

  it('names the field it refuses and stores nothing', async () => {
    const body = leadBody({ phone: 'appelez-moi' })

    const res = await request('POST', '/api/v1/leads', body)

    expect(res.status).toBe(400)
    expect(((await res.json()) as { errors: unknown[] }).errors).toEqual([
      { field: 'phone', code: 'validation.invalid_format' },
    ])
    expect(await leadsNamed(body.facilityName as string)).toEqual([])
  })

  it('refuses a sixth request from one address within the minute', async () => {
    const headers = { 'X-Forwarded-For': '203.0.113.9' }
    for (let i = 0; i < 5; i += 1) {
      expect((await request('POST', '/api/v1/leads', leadBody(), headers)).status).toBe(201)
    }
    const sixth = leadBody()
    const res = await request('POST', '/api/v1/leads', sixth, headers)

    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBeTruthy()
    expect(await leadsNamed(sixth.facilityName as string)).toEqual([])
    expect(
      (await request('POST', '/api/v1/leads', leadBody(), { 'X-Forwarded-For': '203.0.113.10' })).status,
    ).toBe(201)
  })

  it('moves through its statuses on the operator’s word, journalled', async () => {
    const body = leadBody()
    await request('POST', '/api/v1/leads', body)
    const [lead] = await leadsNamed(body.facilityName as string)

    const res = await platform('PATCH', `/leads/${lead.id}`, { status: 'contacted' })

    expect(res.status).toBe(200)
    expect((await leadsNamed(body.facilityName as string))[0].status).toBe('contacted')
    const contacted = (
      (await (await platform('GET', '/leads?status=contacted')).json()) as SalesLeadsResponse
    ).leads
    expect(contacted.map((l) => l.id)).toContain(lead.id)
    const fresh = ((await (await platform('GET', '/leads?status=new')).json()) as SalesLeadsResponse)
      .leads
    expect(fresh.map((l) => l.id)).not.toContain(lead.id)
    expect((await journal('lead.status')).map((r) => r.detail)).toContainEqual({
      leadId: lead.id,
      status: 'contacted',
    })
    expect((await platform('PATCH', `/leads/${lead.id}`, { status: 'won' })).status).toBe(400)
    expect((await platform('PATCH', `/leads/${randomUUID()}`, { status: 'declined' })).status).toBe(404)
    expect((await platform('GET', '/leads?status=won')).status).toBe(400)
  })

  it('becomes a facility in one act: the request converted, its contact and offer on the contract', async () => {
    const planId = await createPlan()
    const body = leadBody({ planId })
    await request('POST', '/api/v1/leads', body)
    const [lead] = await leadsNamed(body.facilityName as string)
    const username = slug('admin')

    const res = await platform('POST', '/sites', {
      name: body.facilityName,
      codePrefix: 'CHZ',
      timeZone: 'Africa/Bamako',
      bootstrapAdmin: { name: 'Awa Diallo', username, password: 'AdminTest2026!', role: 'ItAdmin' },
      leadId: lead.id,
    })

    expect(res.status).toBe(201)
    const created = (await res.json()) as CreateSiteResponse
    expect(await leadsNamed(body.facilityName as string)).toEqual([
      { id: lead.id, status: 'converted', plan_id: planId, site_id: created.site.siteId },
    ])
    expect((await summaryOf(created.site.siteId))?.subscription).toEqual({
      planId,
      trialEndsOn: null,
      paidUntil: null,
      billingContact: { name: 'Awa Diallo', phone: '+223 00 70 00 00', email: 'awa@example.org' },
    })
    expect((await summaryOf(created.site.siteId))?.adminUsername).toBe(username)

    // Same lead cannot become a second facility; refusal must leave no site behind.
    const again = await platform('POST', '/sites', {
      name: 'Doublon',
      codePrefix: 'DBL',
      timeZone: 'Africa/Bamako',
      bootstrapAdmin: {
        name: 'X',
        username: slug('admin'),
        password: 'AdminTest2026!',
        role: 'ItAdmin',
      },
      leadId: lead.id,
    })
    expect(again.status).toBe(404)
    expect(((await again.json()) as { code: string }).code).toBe('lead.not_found')
    expect((await pool.query(`SELECT 1 FROM sites WHERE name = 'Doublon'`)).rowCount).toBe(0)
  })

  it('creates a paid pilot with offer, trial and SMS credit in the same act', async () => {
    const planId = await createPlan()
    const username = slug('pilot')
    const res = await platform('POST', '/sites', {
      name: `Pilote ${username}`,
      codePrefix: 'PLT',
      timeZone: 'Africa/Bamako',
      bootstrapAdmin: {
        name: 'Admin Pilote',
        username,
        password: 'AdminTest2026!',
        role: 'ItAdmin',
      },
      subscription: {
        planId,
        trialEndsOn: '2026-12-31',
        paidUntil: null,
        billingContact: { name: 'Fatou Keita', phone: '+223 00 76 00 00', email: 'fatou@example.org' },
      },
      smsCredit: 200,
    })
    expect(res.status).toBe(201)
    const created = (await res.json()) as CreateSiteResponse
    expect(created.site.subscription).toEqual({
      planId,
      trialEndsOn: '2026-12-31',
      paidUntil: null,
      billingContact: {
        name: 'Fatou Keita',
        phone: '+223 00 76 00 00',
        email: 'fatou@example.org',
      },
    })
    expect(created.site.smsBalance).toBe(200)
    // Missing offer must roll the whole creation back.
    const gone = await platform('POST', '/sites', {
      name: 'Sans offre',
      codePrefix: 'SNO',
      timeZone: 'Africa/Bamako',
      bootstrapAdmin: {
        name: 'X',
        username: slug('gone'),
        password: 'AdminTest2026!',
        role: 'ItAdmin',
      },
      subscription: {
        planId: 'offre-inexistante',
        trialEndsOn: '2026-12-31',
        paidUntil: null,
        billingContact: { name: '', phone: '', email: '' },
      },
    })
    expect(gone.status).toBe(404)
    expect(((await gone.json()) as { code: string }).code).toBe('plan.not_found')
    expect((await pool.query(`SELECT 1 FROM sites WHERE name = 'Sans offre'`)).rowCount).toBe(0)
  })
})

describe('the demo-request purge', () => {
  it('deletes a closed request after 180 days and an open one after a year, and keeps the younger ones', async () => {
    const now = new Date('2027-06-01T00:00:00.000Z')
    const cases = [
      { status: 'declined', days: 181, kept: false },
      { status: 'converted', days: 181, kept: false },
      { status: 'declined', days: 179, kept: true },
      { status: 'new', days: 366, kept: false },
      { status: 'contacted', days: 364, kept: true },
      { status: 'new', days: 200, kept: true },
    ]
    const names: string[] = []
    for (const c of cases) {
      leadRateLimiter.reset()
      const body = leadBody()
      names.push(body.facilityName as string)
      await request('POST', '/api/v1/leads', body)
      await pool.query(
        `UPDATE sales_leads SET status = $2, updated_at = $3::timestamptz - make_interval(days => $4)
          WHERE facility_name = $1`,
        [body.facilityName, c.status, now.toISOString(), c.days],
      )
    }

    const deleted = await purgeOldLeads(pool, now)

    expect(deleted).toBeGreaterThanOrEqual(3)
    for (const [i, c] of cases.entries()) {
      expect((await leadsNamed(names[i])).length, `${c.status} ${c.days} days`).toBe(c.kept ? 1 : 0)
    }
  })
})
