import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { requireIdentityKeyring } from '../config.js'
import { deleteAllPatientIdentity, upsertPatientIdentity } from '../crypto/identityVault.js'
import { createPool, databaseUrl, runMigrations, withTenant } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import { storeConfigEntity, storeMergedPatient } from '../test/bookingFixture.js'
import { demoPhoneMessages, resetSmsConfigForTests } from './gateway.js'
import { phoneDigest, planRecalls, siteSmsOf } from './outbox.js'
import { grantSmsCredit, sendAllDue, sendRecalls } from './service.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()
const ENV = ['SMS_DRIVER', 'CORS_ORIGIN', 'NODE_ENV'] as const
const DAY = 86_400_000

describe('recalls the desk texts to patients due for a follow-up', () => {
  const pool = createPool()
  const siteId = `recall-${randomUUID().slice(0, 8)}`
  const saved: Partial<Record<(typeof ENV)[number], string | undefined>> = {}
  const sms = {
    enabled: true,
    leadHours: [24],
    confirmation: 'RDV le {date}. {link}',
    reminder: 'Rappel : RDV le {date}. {link}',
    recall: '{site} : il est temps de prendre votre prochain rendez-vous de suivi. Réservez : {link}',
  }
  const config = { timeZone: 'UTC', callingCode: '+223', sms }
  const site = () =>
    siteSmsOf({ id: siteId, name: 'Cabinet Rappels', config }) as NonNullable<
      ReturnType<typeof siteSmsOf>
    >

  /** A chart with a number, and the patient's consent to texts when `consents`. */
  async function patient(phone: string | null, consents: boolean): Promise<string> {
    const id = randomUUID()
    await withTenant(pool, siteId, (client) =>
      upsertPatientIdentity(
        client,
        siteId,
        id,
        { family: 'Keita', given: ['Awa'], ...(phone ? { phone } : {}) },
        requireIdentityKeyring(),
      ),
    )
    if (consents) {
      const consentId = randomUUID()
      await storeConfigEntity(pool, siteId, 'Consent', consentId, {
        patientId: id,
        purpose: 'sms-reminders',
        decision: 'permit',
        effectiveDate: '2026-10-01T08:00:00.000Z',
        updatedAt: '2026-10-01T08:00:00.000Z',
      })
      await pool.query(`UPDATE entities SET subject_id = $3 WHERE site_id = $1 AND id = $2`, [
        siteId,
        consentId,
        id,
      ])
    }
    return id
  }

  beforeAll(async () => {
    for (const key of ENV) saved[key] = process.env[key]
    process.env.DATABASE_URL = TEST_DB
    await requireDatabase(pool)
    await runMigrations(pool)
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status, verified_at, config)
       VALUES ($1, 'Cabinet Rappels', 'RAP', 'active', now(), $2::jsonb)`,
      [siteId, JSON.stringify(config)],
    )
    await grantSmsCredit(pool, siteId, 50, null)
  })

  beforeEach(() => {
    process.env.SMS_DRIVER = 'log'
    process.env.CORS_ORIGIN = 'http://localhost:5310'
    delete process.env.NODE_ENV
    resetSmsConfigForTests()
  })

  afterAll(async () => {
    for (const key of ENV) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    resetSmsConfigForTests()
    for (const table of ['sms_messages', 'sms_credit_ledger', 'phone_rules', 'entities']) {
      await pool.query(`DELETE FROM ${table} WHERE site_id = $1`, [siteId])
    }
    await withTenant(pool, siteId, (client) => deleteAllPatientIdentity(client, siteId))
    await pool.query('DELETE FROM platform_audit_log WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM sites WHERE id = $1', [siteId])
    await pool.end()
  })

  it('texts a consenting patient the facility’s recall: its booking page, and no clinical reason', async () => {
    const awa = await patient('+223 00 00 00 01', true)
    const answer = await sendRecalls(pool, siteId, [{ patientId: awa, dueCode: 'cpn:enrolment-1' }])
    expect(answer).toEqual({
      ok: true,
      results: [{ patientId: awa, dueCode: 'cpn:enrolment-1', outcome: 'planned' }],
    })
    const [message] = demoPhoneMessages(siteId).filter((m) => m.to === '+223 00 00 00 01')
    expect(message?.text).toBe(
      `Cabinet Rappels : il est temps de prendre votre prochain rendez-vous de suivi. Réservez : http://localhost:5310/rdv/${siteId}`,
    )
  })

  it('says why a patient is not texted: no consent, no number, a number that opted out', async () => {
    const refused = await patient('+223 00 00 00 02', false)
    const noNumber = await patient(null, true)
    const optedOut = await patient('+223 00 00 00 03', true)
    await pool.query(`INSERT INTO phone_rules (site_id, phone_hash, rule) VALUES ($1, $2, 'opt_out')`, [
      siteId,
      phoneDigest(siteId, '+223 00 00 00 03', '+223'),
    ])
    const results = await withTenant(pool, siteId, (client) =>
      planRecalls(
        client,
        site(),
        [
          { patientId: refused, dueCode: 'vax:PENTA:2' },
          { patientId: noNumber, dueCode: 'vax:PENTA:2' },
          { patientId: optedOut, dueCode: 'vax:PENTA:2' },
        ],
        new Date(),
      ),
    )
    expect(results.map((r) => r.outcome)).toEqual(['no_consent', 'no_phone', 'opted_out'])
    const { rows } = await pool.query(
      `SELECT 1 FROM sms_messages WHERE site_id = $1 AND subject_id = ANY($2::text[])`,
      [siteId, [refused, noNumber, optedOut]],
    )
    expect(rows).toHaveLength(0)
  })

  it('recalls a patient once a week, however many follow-ups are due', async () => {
    const moussa = await patient('+223 00 00 00 04', true)
    const plan = (at: Date, dueCode: string) =>
      withTenant(pool, siteId, (client) =>
        planRecalls(client, site(), [{ patientId: moussa, dueCode }], at),
      )
    // Relative to the moment the first one is written, so the test holds at any hour of any day.
    const first = Date.now()
    const both = await withTenant(pool, siteId, (client) =>
      planRecalls(
        client,
        site(),
        [
          { patientId: moussa, dueCode: 'vax:PENTA:3' },
          { patientId: moussa, dueCode: 'vax:VPO:3' },
        ],
        new Date(first),
      ),
    )
    expect(both.map((r) => r.outcome)).toEqual(['planned', 'recent'])
    expect((await plan(new Date(first + 6 * DAY), 'vax:VPO:3'))[0]?.outcome).toBe('recent')
    expect((await plan(new Date(first + 8 * DAY), 'vax:VPO:3'))[0]?.outcome).toBe('planned')
  })

  it('recalls a person once whichever of their merged records is due, at the number of the one that stays', async () => {
    const kept = await patient('+223 00 00 00 06', false)
    const duplicate = await patient('+223 00 00 00 07', true)
    await storeMergedPatient(pool, siteId, duplicate, kept)
    const results = await withTenant(pool, siteId, (client) =>
      planRecalls(
        client,
        site(),
        [
          { patientId: duplicate, dueCode: 'vax:PENTA:3' },
          { patientId: kept, dueCode: 'vax:VPO:3' },
        ],
        new Date(),
      ),
    )
    expect(results.map((r) => r.outcome)).toEqual(['planned', 'recent'])
    await sendAllDue(pool)
    const numbers = demoPhoneMessages(siteId).map((m) => m.to)
    expect(numbers).toContain('+223 00 00 00 06')
    expect(numbers).not.toContain('+223 00 00 00 07')
  })

  it('refuses where the facility wrote no recall text', async () => {
    await pool.query(`UPDATE sites SET config = config #- '{sms,recall}' WHERE id = $1`, [siteId])
    const awa = await patient('+223 00 00 00 05', true)
    expect(await sendRecalls(pool, siteId, [{ patientId: awa, dueCode: 'cpn:x' }])).toEqual({
      ok: false,
      code: 'sms.unavailable',
    })
    await pool.query(`UPDATE sites SET config = $2::jsonb WHERE id = $1`, [
      siteId,
      JSON.stringify(config),
    ])
  })
})
