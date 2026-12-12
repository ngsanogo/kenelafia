/**
 * Two patients, one slot, the same moment: the slot is booked once, never twice.
 *
 * The sequential tests of booking.test.ts get their refusal from the application's own check (the
 * second request sees the first booking and finds no free slot). Under a real race both requests
 * may pass that check before either commits: the clinician's advisory lock orders two bookings made
 * through the page, and the unique index on a booked slot (`online_bookings_slot_unique`) stands
 * behind a row written any other way. Without these tests, dropping either, or answering the
 * index's violation with a 500, went unnoticed.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { BookingIdentity } from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../config.js'
import { encryptField } from '../crypto/payloadCrypto.js'
import { openTestPool } from '../sync/testHelpers.js'
import { bookableSiteConfig, seedBookableClinician, utcDayAt } from '../test/bookingFixture.js'
import { publicBook } from './service.js'

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

/** A verified practice of its own, on UTC, with one physician patients book for one motive. */
async function newPractice(): Promise<{ siteId: string; practitionerId: string; motiveId: string }> {
  const siteId = `race-${randomUUID().slice(0, 8)}`
  const practitionerId = randomUUID()
  await pool.query(
    `INSERT INTO sites (id, name, code_prefix, status, verified_at, config)
     VALUES ($1, 'Cabinet Course', 'RCE', 'active', now(), $2::jsonb)`,
    [siteId, JSON.stringify(bookableSiteConfig())],
  )
  await pool.query(
    `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
     VALUES ($1, $2, 'medecin', 'Dr Awa', 'Physician', '{}')`,
    [siteId, practitionerId],
  )
  return { siteId, practitionerId, motiveId: await seedBookableClinician(pool, siteId, practitionerId) }
}

/** Tomorrow at 09:00, inside the physician's hours: a slot ahead whatever the hour of the run. */
function bookableSlot(): { start: string; end: string } {
  return { start: utcDayAt(1, '09:00'), end: utcDayAt(1, '09:30') }
}

/** Two patients with numbers of their own: the cap on one number's bookings stays out of the race. */
const patient = (family: string, phone: string): BookingIdentity => ({ family, given: 'Awa', phone })

async function bookedRows(siteId: string, start: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM online_bookings
      WHERE site_id = $1 AND scheduled_start = $2 AND status = 'booked'`,
    [siteId, start],
  )
  return Number(rows[0].n)
}

/** Resolves once a backend of this database waits on a lock: the racing booking has reached its insert. */
async function aBookingWaitsOnALock(): Promise<void> {
  const deadline = Date.now() + 10_000
  for (;;) {
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    )
    if (Number(rows[0].n) > 0) return
    if (Date.now() > deadline) throw new Error('no booking ever waited on the slot lock')
    await new Promise((resolve) => setImmediate(resolve))
  }
}

describe('two bookings of one slot at the same moment', () => {
  it('a booking racing one still being written waits for it, then is refused as taken', async () => {
    const practice = await newPractice()
    const slot = bookableSlot()
    const first = await pool.connect()
    await first.query('BEGIN')
    await first.query(
      `INSERT INTO online_bookings
         (id, site_id, practitioner_user_id, scheduled_start, scheduled_end, status, confirmation_code, identity_enc)
       VALUES ($1, $2, $3, $4, $5, 'booked', 'FIRSTCOD', $6)`,
      [
        randomUUID(),
        practice.siteId,
        practice.practitionerId,
        slot.start,
        slot.end,
        encryptField(
          requirePayloadKeyring(),
          practice.siteId,
          JSON.stringify(patient('Traoré', '+00 20 21 00 07')),
        ),
      ],
    )

    const second = publicBook(pool, practice.siteId, {
      motiveId: practice.motiveId,
      clinicianId: practice.practitionerId,
      start: slot.start,
      returning: false,
      smsReminders: false,
      identity: patient('Diallo', '+00 20 21 00 08'),
    })
    await aBookingWaitsOnALock()
    await first.query('COMMIT')
    first.release()

    expect(await second).toEqual({ ok: false, code: 'booking.slot_taken' })
    expect(await bookedRows(practice.siteId, slot.start)).toBe(1)
  })

  it('of two patients submitting the same slot at once, exactly one gets it', async () => {
    const practice = await newPractice()
    const slot = bookableSlot()
    const book = (family: string, phone: string) =>
      publicBook(pool, practice.siteId, {
        motiveId: practice.motiveId,
        clinicianId: practice.practitionerId,
        start: slot.start,
        returning: false,
        smsReminders: false,
        identity: patient(family, phone),
      })

    const outcomes = await Promise.all([
      book('Traoré', '+00 20 21 00 07'),
      book('Diallo', '+00 20 21 00 08'),
    ])

    expect(outcomes.filter((o) => o.ok)).toHaveLength(1)
    expect(await bookedRows(practice.siteId, slot.start)).toBe(1)
  })
})
