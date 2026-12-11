import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { AcceptedBooking, BookingRequest } from '@kenelafia/api-contract'
import { withTenant } from '../db/db.js'
import { openTestPool } from '../sync/testHelpers.js'
import { storeAgenda, storeMotive, utcDayAt } from '../test/bookingFixture.js'
import { demoPhoneMessages, resetSmsConfigForTests } from '../sms/gateway.js'
import { sendDue, siteSmsOf } from '../sms/outbox.js'
import { grantSmsCredit } from '../sms/service.js'
import { manageCancel, manageEarlier, manageMove } from './manage.js'
import { planSiteOffers } from './offers.js'
import { publicBook, type SiteRow } from './service.js'

const ENV = ['SMS_DRIVER', 'CORS_ORIGIN', 'NODE_ENV'] as const

const config = {
  timeZone: 'UTC',
  callingCode: '+223',
  booking: {
    enabled: true,
    horizonDays: 14,
    minLeadMinutes: 0,
    cancelCutoffHours: 2,
    directoryListed: false,
    paymentMethods: ['cash'],
    languages: [],
  },
  sms: {
    enabled: true,
    leadHours: [24],
    confirmation: 'RDV le {date} à {time}. {link}',
    reminder: 'Rappel : RDV le {date} à {time}. {link}',
    offer: 'Un créneau s’est libéré le {date} à {time} avec {clinician}. Le prendre : {link}',
  },
}

let pool: pg.Pool
const saved: Partial<Record<(typeof ENV)[number], string | undefined>> = {}

beforeAll(async () => {
  for (const key of ENV) saved[key] = process.env[key]
  pool = await openTestPool()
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
  await pool.end()
})

/**
 * A practice of its own: one physician receiving a single half-hour a day, so each day holds one
 * time and what is free is easy to know, and a facility that texts offers.
 */
async function newPractice() {
  const siteId = `offer-${randomUUID().slice(0, 8)}`
  const doctor = randomUUID()
  const motiveId = randomUUID()
  let phones = 0
  await pool.query(
    `INSERT INTO sites (id, name, code_prefix, status, verified_at, config)
     VALUES ($1, 'Cabinet Offres', 'OFR', 'active', now(), $2::jsonb)`,
    [siteId, JSON.stringify(config)],
  )
  await pool.query(
    `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
     VALUES ($1, $2, 'awa', 'Dr Awa', 'Physician', '{}')`,
    [siteId, doctor],
  )
  await storeMotive(pool, siteId, motiveId, { practitionerIds: [doctor] })
  await storeAgenda(pool, siteId, doctor, {
    weekly: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '09:00', end: '09:30' })),
  })
  await grantSmsCredit(pool, siteId, 50, null)

  const siteRow = (): SiteRow => ({
    id: siteId,
    name: 'Cabinet Offres',
    status: 'active',
    verified_at: new Date(),
    config,
  })

  async function book(days: number): Promise<AcceptedBooking> {
    phones += 1
    const request: BookingRequest = {
      motiveId,
      start: utcDayAt(days, '09:00'),
      returning: true,
      smsReminders: false,
      identity: {
        family: 'Diallo',
        given: 'Awa',
        phone: `+223 00 00 00 ${String(phones).padStart(2, '0')}`,
      },
    }
    const result = await publicBook(pool, siteId, request)
    if (!result.ok) throw new Error(result.code)
    return result.body
  }

  return {
    siteId,
    book,
    sms: () => siteSmsOf(siteRow()) as NonNullable<ReturnType<typeof siteSmsOf>>,
    plan: () => withTenant(pool, siteId, (client) => planSiteOffers(client, siteRow())),

    /** Book every day still free from today to `until`, so nothing before it is free. */
    async takeEveryFreeDay(until: number): Promise<Map<number, AcceptedBooking>> {
      const taken = new Map<number, AcceptedBooking>()
      for (let day = 0; day <= until; day++) {
        if (utcDayAt(day, '09:00') <= new Date().toISOString().slice(0, 19)) continue
        taken.set(day, await book(day))
      }
      return taken
    },

    async free(day: number): Promise<void> {
      await pool.query(
        `UPDATE online_bookings SET status = 'cancelled'
          WHERE site_id = $1 AND scheduled_start = $2 AND status = 'booked'`,
        [siteId, utcDayAt(day, '09:00')],
      )
    },

    /** Offers planned so far: for the visit at `to`, the earlier time `at`. */
    async offersPlanned(): Promise<{ to: string; at: string }[]> {
      const { rows } = await pool.query<{ to: string; at: string }>(
        `SELECT appointment_start AS to, offer_start AS at FROM sms_messages
          WHERE site_id = $1 AND kind = 'offer' ORDER BY created_at, appointment_start`,
        [siteId],
      )
      return rows
    },
  }
}

describe('an earlier free time, texted to the patients who asked', () => {
  it('texts a time that frees up earlier, once, and the patient takes it with their link', async () => {
    const practice = await newPractice()
    const taken = await practice.takeEveryFreeDay(2)
    const patient = await practice.book(3)
    const asked = await manageEarlier(pool, patient.manageToken, true)
    expect(asked.ok && asked.body.earlier).toEqual({ wanted: true })
    // Nothing earlier is free: nothing to text.
    expect(await practice.plan()).toBe(0)

    // The first day's patient cancels from their own link: that time is offered.
    const first = taken.get(1)
    if (!first) throw new Error('the first day was not booked')
    expect((await manageCancel(pool, first.manageToken)).ok).toBe(true)
    expect(await practice.plan()).toBe(1)
    const day = utcDayAt(1, '09:00')
    expect(await practice.offersPlanned()).toEqual([{ to: patient.start, at: day }])
    // The same time is not texted twice.
    expect(await practice.plan()).toBe(0)

    await sendDue(pool, practice.sms())
    // Every booking also had its confirmation: read the offer itself.
    const offer = demoPhoneMessages(practice.siteId).find((m) => m.text.startsWith('Un créneau'))
    expect(offer?.text).toBe(
      `Un créneau s'est libéré le ${day.slice(8, 10)}/${day.slice(5, 7)} à 09:00 avec Dr Awa. Le prendre : http://localhost:5310/r/${patient.manageToken}`,
    )

    // The patient moves to it: the request is answered.
    const moved = await manageMove(pool, patient.manageToken, day)
    expect(moved.ok && moved.body.start).toBe(day)
    expect(moved.ok && moved.body.earlier).toEqual({ wanted: false })
  })

  it('does not text a time that was already free when the patient asked', async () => {
    const practice = await newPractice()
    await practice.takeEveryFreeDay(4)
    const patient = await practice.book(6)
    // The fifth day is free when the patient asks: they saw it and chose the sixth.
    expect((await manageEarlier(pool, patient.manageToken, true)).ok).toBe(true)
    expect(await practice.plan()).toBe(0)
  })

  it('offers a freed time to three patients at most, the first to have asked first', async () => {
    const practice = await newPractice()
    await practice.takeEveryFreeDay(8)
    const waiting = [
      await practice.book(9),
      await practice.book(10),
      await practice.book(11),
      await practice.book(12),
    ]
    for (const booking of waiting) {
      expect((await manageEarlier(pool, booking.manageToken, true)).ok).toBe(true)
    }
    await practice.free(8)
    expect(await practice.plan()).toBe(3)
    const offered = await practice.offersPlanned()
    expect(new Set(offered.map((o) => o.to))).toEqual(new Set(waiting.slice(0, 3).map((b) => b.start)))
    expect(offered.every((o) => o.at === utcDayAt(8, '09:00'))).toBe(true)
    // The fourth patient is not offered that time on a later pass either.
    expect(await practice.plan()).toBe(0)
  })

  it('drops an offer the patient stopped asking for before it left', async () => {
    const practice = await newPractice()
    await practice.takeEveryFreeDay(12)
    const patient = await practice.book(13)
    expect((await manageEarlier(pool, patient.manageToken, true)).ok).toBe(true)
    await practice.free(12)
    expect(await practice.plan()).toBe(1)
    expect(await practice.offersPlanned()).toEqual([{ to: patient.start, at: utcDayAt(12, '09:00') }])
    expect((await manageEarlier(pool, patient.manageToken, false)).ok).toBe(true)
    await sendDue(pool, practice.sms())
    // The witness: the sender read the offer and dropped it, rather than not reaching it yet.
    const { rows } = await pool.query<{ status: string; suppression: string | null }>(
      `SELECT status, suppression FROM sms_messages WHERE site_id = $1 AND kind = 'offer'`,
      [practice.siteId],
    )
    expect(rows).toEqual([{ status: 'cancelled', suppression: 'changed' }])
    // The patient's own confirmation carries their link too; no offer reached them.
    expect(
      demoPhoneMessages(practice.siteId).filter((m) => m.text.includes(`/r/${patient.manageToken}`)),
    ).toEqual([expect.objectContaining({ text: expect.stringMatching(/^RDV le /) })])
  })
})
