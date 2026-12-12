/**
 * The public page offers a time by the agenda's own rules: what the desk's agenda shows taken is
 * taken online, what it shows free is offered, clinician by clinician. Each test opens a practice of
 * its own, so no test can see another one's appointments, leaves or bookings.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { writeAgendaIndex } from '../agenda/agendaIndex.js'
import { requirePayloadKeyring } from '../config.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'
import { withTenant } from '../db/db.js'
import { openTestPool } from '../sync/testHelpers.js'
import { bookableSiteConfig, storeAgenda, storeMotive, utcDayAt } from '../test/bookingFixture.js'
import {
  claimBooking,
  listStaffBookings,
  markBookingImported,
  publicAvailability,
  publicBook,
  releaseBookingClaim,
} from './service.js'

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

interface Practice {
  siteId: string
  /** The physician the tests book. */
  awa: string
  /** A colleague receiving at the same hours. */
  bah: string
  motiveId: string
}

/** A verified practice on UTC: two physicians receiving 08:00–18:00 every day, one 30-minute motive. */
async function newPractice(): Promise<Practice> {
  const practice = {
    siteId: `agenda-${randomUUID().slice(0, 8)}`,
    awa: randomUUID(),
    bah: randomUUID(),
    motiveId: randomUUID(),
  }
  await pool.query(
    `INSERT INTO sites (id, name, code_prefix, status, verified_at, config)
     VALUES ($1, 'Cabinet Agenda', 'AGD', 'active', now(), $2::jsonb)`,
    [practice.siteId, JSON.stringify(bookableSiteConfig())],
  )
  await pool.query(
    `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
     VALUES ($1, $2, 'awa', 'Dr Awa', 'Physician', '{}'), ($1, $3, 'bah', 'Dr Bah', 'Physician', '{}')`,
    [practice.siteId, practice.awa, practice.bah],
  )
  await storeMotive(pool, practice.siteId, practice.motiveId, {
    practitionerIds: [practice.awa, practice.bah],
  })
  await storeAgenda(pool, practice.siteId, practice.awa)
  await storeAgenda(pool, practice.siteId, practice.bah)
  return practice
}

/** Is `start` offered with this physician? */
async function offered(practice: Practice, clinicianId: string, start: string): Promise<boolean> {
  const result = await publicAvailability(pool, practice.siteId, {
    motiveId: practice.motiveId,
    clinicianId,
    from: start.slice(0, 10),
    days: 1,
    returning: true,
  })
  if (!result.ok) throw new Error(`availability refused: ${result.code}`)
  return result.body.days.some((day) => day.slots.some((slot) => slot.start === start))
}

/** An entity a workstation pushed, stored and indexed as `saveEntity` does. */
async function storeIndexed(
  practice: Practice,
  kind: 'Appointment' | 'PractitionerUnavailability',
  id: string,
  fields: Record<string, unknown>,
): Promise<void> {
  const payload = { id, kind, siteId: practice.siteId, del: 0, ...fields }
  await withTenant(pool, practice.siteId, async (client) => {
    await client.query(
      `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
       VALUES ($1, $2, $3, $4, 1, '000000000000001:00000:server')
       ON CONFLICT (site_id, entity_type, id) DO UPDATE SET payload = EXCLUDED.payload`,
      [
        id,
        practice.siteId,
        kind,
        JSON.stringify(encryptPayload(requirePayloadKeyring(), practice.siteId, payload)),
      ],
    )
    await writeAgendaIndex(client, practice.siteId, kind, id, payload)
  })
}

async function book(practice: Practice, start: string): Promise<string> {
  const result = await publicBook(pool, practice.siteId, {
    motiveId: practice.motiveId,
    clinicianId: practice.awa,
    start,
    returning: true,
    smsReminders: false,
    identity: { family: 'Traoré', given: 'Awa', phone: `+223 00 ${String(Math.random()).slice(2, 8)}` },
  })
  if (!result.ok) throw new Error(`booking refused: ${result.code}`)
  return result.body.confirmationCode
}

async function staffRow(practice: Practice, device: string, code: string) {
  return (await listStaffBookings(pool, practice.siteId, device)).find(
    (b) => b.confirmationCode === code,
  )
}

describe('the appointments the agenda holds', () => {
  it('keep their time taken for their own physician only', async () => {
    const practice = await newPractice()
    const start = utcDayAt(2, '10:00')
    await storeIndexed(practice, 'Appointment', randomUUID(), {
      practitionerId: practice.bah,
      scheduledStart: start,
      scheduledEnd: utcDayAt(2, '10:30'),
      status: 'booked',
    })

    expect(await offered(practice, practice.bah, start)).toBe(false)
    expect(await offered(practice, practice.awa, start)).toBe(true)
  })

  it('give their time back once a workstation deleted them', async () => {
    const practice = await newPractice()
    const id = randomUUID()
    const start = utcDayAt(2, '11:00')
    const appointment = {
      practitionerId: practice.awa,
      scheduledStart: start,
      scheduledEnd: utcDayAt(2, '11:30'),
      status: 'booked',
    }
    await storeIndexed(practice, 'Appointment', id, appointment)
    expect(await offered(practice, practice.awa, start)).toBe(false)

    await storeIndexed(practice, 'Appointment', id, { ...appointment, del: 1 })
    expect(await offered(practice, practice.awa, start)).toBe(true)
  })
})

describe('the leaves a physician declared', () => {
  it('close every day of a leave that spans several', async () => {
    const practice = await newPractice()
    await storeIndexed(practice, 'PractitionerUnavailability', randomUUID(), {
      practitionerId: practice.awa,
      start: utcDayAt(3, '00:00'),
      end: utcDayAt(5, '00:00'),
    })

    expect(await offered(practice, practice.awa, utcDayAt(3, '09:00'))).toBe(false)
    expect(await offered(practice, practice.awa, utcDayAt(4, '17:00'))).toBe(false)
    expect(await offered(practice, practice.awa, utcDayAt(5, '09:00'))).toBe(true)
  })

  it('give their times back once cancelled, and never close a colleague’s', async () => {
    const practice = await newPractice()
    const id = randomUUID()
    const leave = {
      practitionerId: practice.awa,
      start: utcDayAt(3, '08:00'),
      end: utcDayAt(3, '12:00'),
    }
    await storeIndexed(practice, 'PractitionerUnavailability', id, leave)

    expect(await offered(practice, practice.awa, utcDayAt(3, '09:00'))).toBe(false)
    expect(await offered(practice, practice.bah, utcDayAt(3, '09:00'))).toBe(true)

    await storeIndexed(practice, 'PractitionerUnavailability', id, { ...leave, del: 1 })
    expect(await offered(practice, practice.awa, utcDayAt(3, '09:00'))).toBe(true)
  })
})

describe('a booking on its way to the agenda', () => {
  it('keeps its time taken while a desk is attaching it, and leaves the list for that desk', async () => {
    const practice = await newPractice()
    const start = utcDayAt(2, '14:00')
    const code = await book(practice, start)
    const row = await staffRow(practice, 'desk-a', code)
    expect(await claimBooking(pool, practice.siteId, row?.id ?? '', 'desk-a')).toEqual({ ok: true })

    expect(await offered(practice, practice.awa, start)).toBe(false)
    // The claiming desk still sees it; another desk does not, until the claim is released.
    expect(await staffRow(practice, 'desk-a', code)).toBeDefined()
    expect(await staffRow(practice, 'desk-b', code)).toBeUndefined()

    expect(await releaseBookingClaim(pool, practice.siteId, row?.id ?? '', 'desk-a')).toEqual({
      ok: true,
    })
    expect(await staffRow(practice, 'desk-b', code)).toBeDefined()
    expect(await claimBooking(pool, practice.siteId, row?.id ?? '', 'desk-b')).toEqual({ ok: true })
  })

  it('stays taken once imported, while the appointment it became has not reached the server', async () => {
    const practice = await newPractice()
    const start = utcDayAt(2, '15:00')
    const code = await book(practice, start)
    const row = await staffRow(practice, 'desk-a', code)
    await claimBooking(pool, practice.siteId, row?.id ?? '', 'desk-a')
    expect(
      await markBookingImported(pool, practice.siteId, row?.id ?? '', 'desk-a', randomUUID()),
    ).toEqual({ ok: true })

    expect(await staffRow(practice, 'desk-a', code)).toBeUndefined()
    expect(await offered(practice, practice.awa, start)).toBe(false)
  })
})
