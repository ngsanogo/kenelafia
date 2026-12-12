import { createHmac, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { BookingRequest, SmsOverview } from '@kenelafia/api-contract'
import { claimBooking, listStaffBookings, markBookingImported, publicBook } from '../booking/service.js'
import {
  claimPatientAction,
  decidePatientAction,
  listPatientActions,
  manageMove,
  manageSmsStop,
} from '../booking/manage.js'
import { createPool, databaseUrl, runMigrations, withTenant } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import {
  bookableSiteConfig,
  seedBookableClinician,
  storeConfigEntity,
  storeIndexedAppointment,
  storeMergedPatient,
  utcDayAt,
} from '../test/bookingFixture.js'
import { requireIdentityKeyring } from '../config.js'
import { upsertPatientIdentity } from '../crypto/identityVault.js'
import { demoPhoneMessages, readSmsConfig, resetSmsConfigForTests } from './gateway.js'
import { planAppliedMoves, planRecalls, planSiteReminders, sendDue, siteSmsOf } from './outbox.js'
import {
  grantSmsCredit,
  recordReceipt,
  sendAllDue,
  sendRecalls,
  sendTestMessage,
  smsOverview,
} from './service.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()

const ENV = [
  'SMS_DRIVER',
  'CORS_ORIGIN',
  'SMS_HTTP_URL',
  'SMS_SENDER',
  'SMS_HTTP_TOKEN',
  'SMS_RECEIPT_SECRET',
  'NODE_ENV',
] as const

describe('text messages to patients', () => {
  const pool = createPool()
  // Isolated site per test so journal/credit do not leak between cases.
  let siteId = ''
  const doctor = randomUUID()
  let motiveId = ''
  const saved: Partial<Record<(typeof ENV)[number], string | undefined>> = {}
  const settings = {
    enabled: true,
    leadHours: [24, 2],
    confirmation: '{site} : RDV le {date} à {time} avec {clinician}. Code {code}. Gérer : {link}',
    reminder: 'Rappel {site} : RDV le {date} à {time}. {link}',
  }
  const config = { ...bookableSiteConfig(), callingCode: '+223', sms: settings }

  beforeAll(async () => {
    for (const key of ENV) saved[key] = process.env[key]
    process.env.DATABASE_URL = TEST_DB
    await requireDatabase(pool)
    await runMigrations(pool)
  })

  beforeEach(async () => {
    process.env.SMS_DRIVER = 'log'
    process.env.CORS_ORIGIN = 'http://localhost:5310'
    delete process.env.NODE_ENV
    resetSmsConfigForTests()
    siteId = `sms-${randomUUID().slice(0, 8)}`
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status, verified_at, config)
       VALUES ($1, 'Cabinet SMS', 'SMS', 'active', now(), $2::jsonb)`,
      [siteId, JSON.stringify(config)],
    )
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, 'awa', 'Dr Awa', 'Physician', '{}')`,
      [siteId, doctor],
    )
    motiveId = await seedBookableClinician(pool, siteId, doctor)
    await grantSmsCredit(pool, siteId, 20, null)
  })

  afterAll(async () => {
    for (const key of ENV) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    resetSmsConfigForTests()
    await pool.end()
  })

  const site = () =>
    siteSmsOf({ id: siteId, name: 'Cabinet SMS', config }) as NonNullable<ReturnType<typeof siteSmsOf>>

  async function book(start: string, phone: string, smsReminders = true) {
    const request: BookingRequest = {
      motiveId,
      start,
      returning: true,
      smsReminders,
      identity: { family: 'Diallo', given: 'Awa', phone },
    }
    const result = await publicBook(pool, siteId, request)
    if (!result.ok) throw new Error(result.code)
    return result.body
  }

  async function overview(): Promise<SmsOverview> {
    return smsOverview(pool, siteId)
  }

  it('sends the confirmation at once, with the manage link and the code, to every online booking', async () => {
    // Confirmation is sent even when reminders are off.
    const start = utcDayAt(3, '09:00')
    const booked = await book(start, '+223 00 00 00 01', false)
    const [message] = demoPhoneMessages(siteId)
    expect(message?.to).toBe('+223 00 00 00 01')
    expect(message?.text).toBe(
      `Cabinet SMS : RDV le ${start.slice(8, 10)}/${start.slice(5, 7)} à 09:00 avec Dr Awa. Code ${booked.confirmationCode}. Gérer : http://localhost:5310/r/${booked.manageToken}`,
    )
    const journal = await overview()
    expect(journal.driver).toBe('log')
    expect(journal.balance).toBe(20 - (journal.journal[0]?.segments ?? 0))
    expect(journal.journal[0]).toMatchObject({
      kind: 'confirmation',
      status: 'sent',
      to: '•• •• •• 01',
    })

    await book(utcDayAt(3, '10:00'), '+223 00 00 00 02', true)
    expect(demoPhoneMessages(siteId).map((m) => m.to)).toEqual(['+223 00 00 00 02', '+223 00 00 00 01'])
  })

  it('plans reminders only for the online bookings that asked for them', async () => {
    const quiet = utcDayAt(1, '16:00')
    const asked = utcDayAt(1, '17:00')
    await book(quiet, '+223 00 00 00 13', false)
    await book(asked, '+223 00 00 00 14', true)
    await withTenant(pool, siteId, (client) => planSiteReminders(client, site(), new Date()))
    const { rows } = await withTenant(pool, siteId, (client) =>
      client.query<{ appointment_start: string }>(
        `SELECT DISTINCT appointment_start FROM sms_messages WHERE site_id = $1 AND kind = 'reminder'`,
        [siteId],
      ),
    )
    expect(rows.map((r) => r.appointment_start)).toEqual([asked])
  })

  /** The opening of the confirmation text that names `start`. */
  const confirms = (start: string) =>
    `Cabinet SMS : RDV le ${start.slice(8, 10)}/${start.slice(5, 7)} à ${start.slice(11, 16)} avec Dr Awa.`

  it('confirms the new time when the patient moves a booking no desk has attached', async () => {
    const from = utcDayAt(6, '09:00')
    const to = utcDayAt(6, '11:00')
    const booked = await book(from, '+223 00 00 00 15', false)
    const moved = await manageMove(pool, booked.manageToken, to)
    expect(moved.ok).toBe(true)
    const [latest, first] = demoPhoneMessages(siteId)
    expect(first?.text.startsWith(confirms(from))).toBe(true)
    expect(latest).toMatchObject({ to: '+223 00 00 00 15' })
    expect(latest?.text).toBe(
      `${confirms(to)} Code ${booked.confirmationCode}. Gérer : http://localhost:5310/r/${booked.manageToken}`,
    )
  })

  it('confirms a move the desk applied, once the moved appointment has reached the server', async () => {
    const start = utcDayAt(7, '09:00')
    const target = utcDayAt(7, '15:00')
    const booked = await book(start, '+223 00 00 00 16', false)
    const row = (await listStaffBookings(pool, siteId, 'desk')).find(
      (b) => b.confirmationCode === booked.confirmationCode,
    )
    if (!row) throw new Error('booking missing')
    const appointmentId = randomUUID()
    expect(await claimBooking(pool, siteId, row.id, 'desk')).toEqual({ ok: true })
    expect(await markBookingImported(pool, siteId, row.id, 'desk', appointmentId)).toEqual({ ok: true })
    const appointment = (scheduledStart: string, scheduledEnd: string) =>
      storeIndexedAppointment(pool, siteId, appointmentId, {
        practitionerId: doctor,
        scheduledStart,
        scheduledEnd,
        status: 'booked',
      })
    await appointment(start, utcDayAt(7, '09:30'))
    expect((await manageMove(pool, booked.manageToken, target)).ok).toBe(true)
    const planMoves = () =>
      withTenant(pool, siteId, (client) => planAppliedMoves(client, site(), new Date()))

    // Planner must not run until agenda reflects the move.
    expect(await planMoves()).toBe(0)
    const [action] = (await listPatientActions(pool, siteId, 'desk')).filter(
      (a) => a.appointmentId === appointmentId,
    )
    expect(await claimPatientAction(pool, siteId, action.id, 'desk')).toEqual({ ok: true })
    expect(await decidePatientAction(pool, siteId, action.id, 'desk', { applied: true })).toEqual({
      ok: true,
    })
    // Applied locally but appointment not pushed yet.
    expect(await planMoves()).toBe(0)

    await appointment(target, utcDayAt(7, '15:30'))
    expect(await planMoves()).toBe(1)
    expect(await planMoves()).toBe(0)
    await sendAllDue(pool)
    expect(demoPhoneMessages(siteId)[0]).toEqual(
      expect.objectContaining({
        to: '+223 00 00 00 16',
        text: `${confirms(target)} Code ${booked.confirmationCode}. Gérer : http://localhost:5310/r/${booked.manageToken}`,
      }),
    )
  })

  it('drops the reminder of a moved booking’s old time and plans the new one', async () => {
    // 2h reminder still in the future for either slot.
    const from = utcDayAt(1, '16:00')
    const to = utcDayAt(1, '17:00')
    const booked = await book(from, '+223 00 00 00 17', true)
    await withTenant(pool, siteId, (client) => planSiteReminders(client, site(), new Date()))
    expect((await manageMove(pool, booked.manageToken, to)).ok).toBe(true)
    await withTenant(pool, siteId, (client) => planSiteReminders(client, site(), new Date()))
    await pool.query(
      `UPDATE sms_messages SET planned_for = now() WHERE site_id = $1 AND kind = 'reminder'`,
      [siteId],
    )
    await sendAllDue(pool)
    const { rows } = await withTenant(pool, siteId, (client) =>
      client.query<{ appointment_start: string; status: string; suppression: string | null }>(
        `SELECT DISTINCT appointment_start, status, suppression FROM sms_messages
          WHERE site_id = $1 AND kind = 'reminder' ORDER BY appointment_start`,
        [siteId],
      ),
    )
    expect(rows).toEqual([
      { appointment_start: from, status: 'cancelled', suppression: 'changed' },
      { appointment_start: to, status: 'sent', suppression: null },
    ])
  })

  it('plans a booking’s reminders once, and sends the one that is due', async () => {
    // 2h reminder still ahead of "now".
    const start = utcDayAt(1, '17:00')
    await book(start, '+223 00 00 00 03')
    const now = new Date()
    expect(
      await withTenant(pool, siteId, (client) => planSiteReminders(client, site(), now)),
    ).toBeGreaterThan(0)
    expect(await withTenant(pool, siteId, (client) => planSiteReminders(client, site(), now))).toBe(0)

    await pool.query(
      `UPDATE sms_messages SET planned_for = now() WHERE site_id = $1 AND kind = 'reminder' AND appointment_start = $2`,
      [siteId, start],
    )
    await sendAllDue(pool)
    const reminder = demoPhoneMessages(siteId).find((m) => m.text.startsWith('Rappel'))
    expect(reminder?.to).toBe('+223 00 00 00 03')
  })

  const setPhone = (patientId: string, phone: string) =>
    withTenant(pool, siteId, (client) =>
      upsertPatientIdentity(
        client,
        siteId,
        patientId,
        { family: 'Keita', given: ['Moussa'], phone },
        requireIdentityKeyring(),
      ),
    )

  /** A decision on texts, noted on a record today. */
  async function decide(patientId: string, decision: 'permit' | 'deny'): Promise<void> {
    const id = randomUUID()
    await storeConfigEntity(pool, siteId, 'Consent', id, {
      patientId,
      purpose: 'sms-reminders',
      decision,
      effectiveDate: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
    await pool.query(`UPDATE entities SET subject_id = $3 WHERE site_id = $1 AND id = $2`, [
      siteId,
      id,
      patientId,
    ])
  }

  /** A visit the desk booked on this chart. */
  async function deskVisit(patientId: string, start: string): Promise<string> {
    const id = randomUUID()
    await storeIndexedAppointment(pool, siteId, id, {
      patientId,
      practitionerId: doctor,
      scheduledStart: start,
      scheduledEnd: `${start.slice(0, 13)}:30:00`,
      status: 'booked',
    })
    await pool.query(`UPDATE agenda_index SET subject_id = $3 WHERE site_id = $1 AND entity_id = $2`, [
      siteId,
      id,
      patientId,
    ])
    return id
  }

  async function sendRemindersNow(): Promise<void> {
    await pool.query(
      `UPDATE sms_messages SET planned_for = now() WHERE site_id = $1 AND kind = 'reminder'`,
      [siteId],
    )
    await sendAllDue(pool)
  }

  it('reminds a consenting patient of a desk appointment, at the number of their chart', async () => {
    const patientId = randomUUID()
    const start = utcDayAt(1, '22:00')
    await setPhone(patientId, '+223 00 00 00 04')
    await decide(patientId, 'permit')
    const appointmentId = await deskVisit(patientId, start)
    await withTenant(pool, siteId, (client) => planSiteReminders(client, site(), new Date()))
    const planned = await withTenant(pool, siteId, (client) =>
      client.query(
        `SELECT count(*)::int AS n FROM sms_messages WHERE site_id = $1 AND appointment_id = $2`,
        [siteId, appointmentId],
      ),
    )
    expect(planned.rows[0]?.n).toBeGreaterThan(0)

    // Stale reminder after appointment time change.
    await storeIndexedAppointment(pool, siteId, appointmentId, {
      patientId,
      practitionerId: doctor,
      scheduledStart: utcDayAt(2, '22:00'),
      scheduledEnd: utcDayAt(2, '22:30'),
      status: 'booked',
    })
    await pool.query(
      `UPDATE sms_messages SET planned_for = now() WHERE site_id = $1 AND appointment_id = $2`,
      [siteId, appointmentId],
    )
    await sendAllDue(pool)
    const after = await withTenant(pool, siteId, (client) =>
      client.query<{ status: string; suppression: string }>(
        `SELECT status, suppression FROM sms_messages WHERE site_id = $1 AND appointment_id = $2`,
        [siteId, appointmentId],
      ),
    )
    expect(after.rows.every((r) => r.status === 'cancelled' && r.suppression === 'changed')).toBe(true)
  })

  it('asks the chart again when a reminder leaves: a withdrawn consent holds it back', async () => {
    const patientId = randomUUID()
    await setPhone(patientId, '+223 00 00 00 21')
    await decide(patientId, 'permit')
    await deskVisit(patientId, utcDayAt(1, '22:00'))
    await withTenant(pool, siteId, (client) => planSiteReminders(client, site(), new Date()))
    await decide(patientId, 'deny')
    await sendRemindersNow()
    expect(demoPhoneMessages(siteId)).toEqual([])
    const { rows } = await pool.query<{ status: string; suppression: string }>(
      `SELECT DISTINCT status, suppression FROM sms_messages WHERE site_id = $1`,
      [siteId],
    )
    expect(rows).toEqual([{ status: 'cancelled', suppression: 'changed' }])
  })

  it('asks the chart again when a reminder leaves: it goes to the number corrected since', async () => {
    const patientId = randomUUID()
    await setPhone(patientId, '+223 00 00 00 22')
    await decide(patientId, 'permit')
    await deskVisit(patientId, utcDayAt(1, '22:00'))
    await withTenant(pool, siteId, (client) => planSiteReminders(client, site(), new Date()))
    await setPhone(patientId, '+223 00 00 00 23')
    await sendRemindersNow()
    const numbers = demoPhoneMessages(siteId).map((m) => m.to)
    expect(new Set(numbers)).toEqual(new Set(['+223 00 00 00 23']))
  })

  it('reads a visit noted on a merged record with the decisions and the number of the one that stays', async () => {
    const [kept, duplicate] = [randomUUID(), randomUUID()]
    await setPhone(kept, '+223 00 00 00 24')
    await setPhone(duplicate, '+223 00 00 00 25')
    await decide(duplicate, 'permit')
    await deskVisit(duplicate, utcDayAt(1, '22:00'))
    await storeMergedPatient(pool, siteId, duplicate, kept)
    await withTenant(pool, siteId, (client) => planSiteReminders(client, site(), new Date()))
    await decide(kept, 'deny')
    expect(
      await withTenant(pool, siteId, (client) =>
        planRecalls(client, site(), [{ patientId: duplicate, dueCode: 'cpn:x' }], new Date()),
      ),
    ).toEqual([{ patientId: duplicate, dueCode: 'cpn:x', outcome: 'no_consent' }])

    await decide(kept, 'permit')
    await sendRemindersNow()
    expect(new Set(demoPhoneMessages(siteId).map((m) => m.to))).toEqual(new Set(['+223 00 00 00 24']))
  })

  it('stops messages to a number that asked, from its manage link', async () => {
    const booked = await book(utcDayAt(4, '09:00'), '+223 00 00 00 05')
    expect(await manageSmsStop(pool, booked.manageToken)).toEqual({ ok: true })
    await manageMove(pool, booked.manageToken, utcDayAt(4, '10:00'))
    const id = await withTenant(pool, siteId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO sms_messages (id, site_id, kind, dedupe_key, planned_for, to_enc, phone_hash)
         SELECT gen_random_uuid(), site_id, 'test', 'test:' || gen_random_uuid(), now(), to_enc, phone_hash
           FROM sms_messages WHERE site_id = $1 AND kind = 'confirmation' ORDER BY created_at DESC LIMIT 1
         RETURNING id::text AS id`,
        [siteId],
      )
      return rows[0]?.id
    })
    await sendDue(pool, site(), id)
    const row = await withTenant(pool, siteId, (client) =>
      client.query<{ status: string; suppression: string }>(
        `SELECT status, suppression FROM sms_messages WHERE id = $1`,
        [id],
      ),
    )
    expect(row.rows[0]).toEqual({ status: 'suppressed', suppression: 'opted_out' })
  })

  it('suppresses what the credit cannot pay for', async () => {
    const before = (await overview()).balance
    await withTenant(pool, siteId, (client) =>
      client.query(`INSERT INTO sms_credit_ledger (site_id, delta, reason) VALUES ($1, $2, 'send')`, [
        siteId,
        -before,
      ]),
    )
    await book(utcDayAt(5, '09:00'), '+223 00 00 00 06')
    expect((await overview()).journal[0]).toMatchObject({
      kind: 'confirmation',
      status: 'suppressed',
      reason: 'no_credit',
    })
    expect((await grantSmsCredit(pool, siteId, 10, null)).ok).toBe(true)
    expect((await overview()).balance).toBe(10)
  })

  it('records a signed delivery receipt, and refuses an unsigned one', async () => {
    await book(utcDayAt(3, '11:00'), '+223 00 00 00 09')
    process.env.SMS_DRIVER = 'http'
    process.env.SMS_HTTP_URL = 'http://127.0.0.1:9/never'
    process.env.SMS_SENDER = 'TEST'
    process.env.SMS_HTTP_TOKEN = 'token'
    process.env.SMS_RECEIPT_SECRET = 'r'.repeat(32)
    resetSmsConfigForTests()
    const { rows } = await withTenant(pool, siteId, (client) =>
      client.query<{ id: string }>(
        `UPDATE sms_messages SET status = 'sent' WHERE id = (
           SELECT id FROM sms_messages WHERE site_id = $1 AND status = 'sent' LIMIT 1) RETURNING id::text AS id`,
        [siteId],
      ),
    )
    const body = JSON.stringify({ reference: `${siteId}.${rows[0]?.id}`, status: 'delivered' })
    const signature = `v1=${createHmac('sha256', 'r'.repeat(32)).update(body).digest('hex')}`
    expect(await recordReceipt(pool, body, 'v1=00')).toEqual({ ok: false, code: 'sms.receipt_invalid' })
    expect(await recordReceipt(pool, body, signature)).toEqual({ ok: true })
    expect((await overview()).journal.some((m) => m.status === 'delivered')).toBe(true)
  })

  it('marks a delivery that failed, and refuses a receipt it cannot read', async () => {
    await book(utcDayAt(3, '15:00'), '+223 00 00 00 12')
    process.env.SMS_DRIVER = 'http'
    process.env.SMS_HTTP_URL = 'http://127.0.0.1:9/never'
    process.env.SMS_SENDER = 'TEST'
    process.env.SMS_HTTP_TOKEN = 'token'
    process.env.SMS_RECEIPT_SECRET = 'r'.repeat(32)
    resetSmsConfigForTests()
    const sign = (body: string) =>
      `v1=${createHmac('sha256', 'r'.repeat(32)).update(body).digest('hex')}`
    const [sent] = (await overview()).journal
    const failed = JSON.stringify({ reference: `${siteId}.${sent?.id}`, status: 'failed' })
    expect(await recordReceipt(pool, failed, sign(failed))).toEqual({ ok: true })
    expect((await overview()).journal[0]).toMatchObject({ id: sent?.id, status: 'failed' })

    const unreadable = [
      'not json',
      JSON.stringify({ reference: siteId, status: 'delivered' }),
      JSON.stringify({ reference: `${siteId}.${sent?.id}`, status: 'read' }),
    ]
    for (const body of unreadable) {
      expect(await recordReceipt(pool, body, sign(body))).toEqual({
        ok: false,
        code: 'validation.failed',
      })
    }
    expect(await recordReceipt(pool, failed, undefined)).toEqual({
      ok: false,
      code: 'sms.receipt_invalid',
    })

    // `log` driver has no receipt secret.
    process.env.SMS_DRIVER = 'log'
    resetSmsConfigForTests()
    expect(await recordReceipt(pool, failed, sign(failed))).toEqual({
      ok: false,
      code: 'sms.receipt_invalid',
    })
  })

  it('sends an administrator’s test message before reminders are on, and says why it cannot', async () => {
    // Test allowed while SMS disabled in site config.
    const off = { ...config, sms: { ...settings, enabled: false } }
    await pool.query(`UPDATE sites SET config = $2::jsonb WHERE id = $1`, [siteId, JSON.stringify(off)])
    expect(await sendTestMessage(pool, siteId, '+223 00 00 00 10')).toEqual({ ok: true })
    expect(demoPhoneMessages(siteId)[0]).toMatchObject({
      to: '+223 00 00 00 10',
      text: expect.stringMatching(/^Cabinet SMS : RDV le /),
    })
    expect((await overview()).journal[0]).toMatchObject({ kind: 'test', status: 'sent' })

    const { balance } = await overview()
    await withTenant(pool, siteId, (client) =>
      client.query(`INSERT INTO sms_credit_ledger (site_id, delta, reason) VALUES ($1, $2, 'send')`, [
        siteId,
        -balance,
      ]),
    )
    expect(await sendTestMessage(pool, siteId, '+223 00 00 00 10')).toEqual({
      ok: false,
      code: 'sms.no_credit',
    })

    const bare = `sms-${randomUUID().slice(0, 8)}`
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status, verified_at, config)
       VALUES ($1, 'Cabinet nu', 'NU', 'active', now(), $2::jsonb)`,
      [bare, JSON.stringify({ timeZone: 'UTC' })],
    )
    expect(await sendTestMessage(pool, bare, '+223 00 00 00 10')).toEqual({
      ok: false,
      code: 'booking.not_configured',
    })
    process.env.SMS_DRIVER = 'none'
    resetSmsConfigForTests()
    expect(await sendTestMessage(pool, siteId, '+223 00 00 00 10')).toEqual({
      ok: false,
      code: 'sms.unavailable',
    })
    expect(await sendRecalls(pool, siteId, [])).toEqual({ ok: false, code: 'sms.unavailable' })
  })

  it('refuses at boot a gateway that cannot work', () => {
    process.env.SMS_DRIVER = 'carrier-pigeon'
    expect(() => readSmsConfig()).toThrow('SMS_DRIVER must be none, log or http')
    process.env.SMS_DRIVER = 'log'
    process.env.NODE_ENV = 'production'
    expect(() => readSmsConfig()).toThrow('refused under NODE_ENV=production')
    delete process.env.NODE_ENV
    process.env.SMS_DRIVER = 'http'
    delete process.env.SMS_HTTP_URL
    expect(() => readSmsConfig()).toThrow('SMS_HTTP_URL')
    process.env.SMS_DRIVER = 'none'
    expect(readSmsConfig().gateway).toBeNull()
  })
})
