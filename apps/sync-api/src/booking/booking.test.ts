import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type {
  AcceptedBooking,
  Availability,
  BookingRequest,
  PublicBookingCatalog,
} from '@kenelafia/api-contract'
import { DEFAULT_BOOKING_POLICY } from '@kenelafia/api-contract'
import {
  claimBooking,
  listStaffBookings,
  markBookingImported,
  publicAvailability,
  publicBook,
  releaseBookingClaim,
  setBookingBlock,
  type AvailabilityQuery,
} from './service.js'
import { createApp } from '../app.js'
import { deviceTokenExpiry, hashToken, newToken } from '../auth/auth.js'
import { requirePayloadKeyring } from '../config.js'
import { createPool, databaseUrl, runMigrations, withTenant } from '../db/db.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'
import { writeAgendaIndex } from '../agenda/agendaIndex.js'
import { mintPersonSession, PERSON_SESSION_HEADER } from '../auth/personSession.js'
import { requireDatabase } from '../test/support.js'
import {
  seedBookableClinician,
  storeAgenda,
  storeConfigEntity,
  storeMotive,
  utcDayAt,
} from '../test/bookingFixture.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()

const identity = { family: 'Traoré', given: 'Awa', phone: '+223 00 00 00 01' }

describe('public patient booking', () => {
  const pool = createPool()
  const siteId = `book-${randomUUID().slice(0, 8)}`
  // Sorted by name on the page: Dr Awa, then Dr Bah.
  const drAwa = randomUUID()
  const drBah = randomUUID()
  const drGone = randomUUID()
  const secretaryId = randomUUID()
  const consult = randomUUID()
  const followUp = randomUUID()
  const scan = randomUUID()
  const retired = randomUUID()
  const long = randomUUID()
  const tariff = randomUUID()

  const config = {
    phone: '+223 00 21 00 01',
    address: '1 Avenue Test',
    city: 'Demo',
    timeZone: 'UTC',
    callingCode: '+223',
    booking: {
      enabled: true,
      horizonDays: 14,
      minLeadMinutes: 0,
      cancelCutoffHours: 2,
      directoryListed: false,
      accessInfo: 'Behind the market',
      paymentMethods: ['cash', 'mobile-money'],
      languages: ['fr', 'bm'],
    },
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    await requireDatabase(pool)
    await runMigrations(pool)
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status, verified_at, config)
       VALUES ($1, 'Cabinet Test', 'BKT', 'active', now(), $2::jsonb)`,
      [siteId, JSON.stringify(config)],
    )
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash, deactivated_at)
       VALUES ($1, $2, 'awa', 'Dr Awa', 'Physician', '{}', NULL),
              ($1, $3, 'bah', 'Dr Bah', 'Midwife', '{}', NULL),
              ($1, $4, 'gone', 'Dr Gone', 'Physician', '{}', now()),
              ($1, $5, 'accueil', 'Secrétariat', 'MedicalSecretary', '{}', NULL)`,
      [siteId, drAwa, drBah, drGone, secretaryId],
    )
    await storeConfigEntity(pool, siteId, 'Tariff', tariff, {
      code: 'CONSULT',
      label: 'Consultation',
      category: 'consultation',
      priceXof: 5000,
      active: true,
    })
    await storeMotive(pool, siteId, consult, {
      label: 'Consultation',
      tariffId: tariff,
      instructions: 'Bring your health booklet.',
      sortOrder: 0,
    })
    await storeMotive(pool, siteId, followUp, {
      label: 'Suivi',
      durationMinutes: 15,
      audience: 'returning',
      sortOrder: 1,
    })
    await storeMotive(pool, siteId, scan, { label: 'Échographie', audience: 'staff', sortOrder: 2 })
    await storeMotive(pool, siteId, retired, { label: 'Ancien', active: false, sortOrder: 3 })
    await storeMotive(pool, siteId, long, {
      label: 'Bilan',
      durationMinutes: 60,
      practitionerIds: [drAwa],
      sortOrder: 4,
    })
    await storeAgenda(pool, siteId, drAwa, { specialty: 'general-practice', languages: ['fr'] })
    await storeAgenda(pool, siteId, drBah, {
      acceptsNewPatients: false,
      stepMinutes: 15,
      weekly: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '08:00', end: '12:00' })),
    })
    // A deactivated account keeps its agenda; the page does not offer them.
    await storeAgenda(pool, siteId, drGone)
  })

  afterAll(async () => {
    await pool.query('DELETE FROM online_bookings WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM agenda_index WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM entities WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM devices WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM facility_users WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM sites WHERE id = $1', [siteId])
    await pool.end()
  })

  function request(start: string, fields: Partial<BookingRequest> = {}): BookingRequest {
    return {
      motiveId: consult,
      start,
      returning: true,
      smsReminders: false,
      identity,
      ...fields,
    }
  }

  async function book(start: string, fields: Partial<BookingRequest> = {}): Promise<AcceptedBooking> {
    const result = await publicBook(pool, siteId, request(start, fields))
    if (!result.ok) throw new Error(`booking refused: ${result.code}`)
    return result.body
  }

  async function availability(
    query: Partial<AvailabilityQuery> & { from: string },
  ): Promise<Availability> {
    const result = await publicAvailability(pool, siteId, {
      motiveId: consult,
      days: 1,
      returning: true,
      ...query,
    })
    if (!result.ok) throw new Error(`availability refused: ${result.code}`)
    return result.body
  }

  /** Is `start` offered for Dr Awa (the consultation motive)? */
  async function offered(start: string): Promise<boolean> {
    const week = await availability({ from: start.slice(0, 10), clinicianId: drAwa })
    return week.days.some((d) => d.slots.some((s) => s.start === start))
  }

  /** The appointment a workstation pushed, as the server stores it (encrypted at rest). */
  async function storeAppointment(id: string, fields: Record<string, unknown>): Promise<void> {
    const payload = encryptPayload(requirePayloadKeyring(), siteId, {
      id,
      kind: 'Appointment',
      siteId,
      del: 0,
      practitionerId: drAwa,
      ...fields,
    })
    await withTenant(pool, siteId, async (client) => {
      await client.query(
        `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
         VALUES ($1, $2, 'Appointment', $3, 1, '000000000000001:00000:server')
         ON CONFLICT (site_id, entity_type, id) DO UPDATE SET payload = EXCLUDED.payload`,
        [id, siteId, JSON.stringify(payload)],
      )
      // What `saveEntity` does in the same transaction.
      await writeAgendaIndex(client, siteId, 'Appointment', id, {
        id,
        kind: 'Appointment',
        practitionerId: drAwa,
        ...fields,
      })
    })
  }

  /** A leave Dr Awa declared on a workstation, as the server stores it. */
  async function storeLeave(start: string, end: string): Promise<void> {
    const id = randomUUID()
    const fields = {
      id,
      kind: 'PractitionerUnavailability',
      siteId,
      del: 0,
      practitionerId: drAwa,
      start,
      end,
    }
    const payload = encryptPayload(requirePayloadKeyring(), siteId, fields)
    await withTenant(pool, siteId, async (client) => {
      await client.query(
        `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
         VALUES ($1, $2, 'PractitionerUnavailability', $3, 1, '000000000000001:00000:server')`,
        [id, siteId, JSON.stringify(payload)],
      )
      await writeAgendaIndex(client, siteId, 'PractitionerUnavailability', id, fields)
    })
  }

  async function importAs(code: string, device: string, appointmentId?: string): Promise<void> {
    const row = (await listStaffBookings(pool, siteId, device)).find((b) => b.confirmationCode === code)
    if (!row) throw new Error('booked row missing from the staff list')
    expect(await claimBooking(pool, siteId, row.id, device)).toEqual({ ok: true })
    expect(await markBookingImported(pool, siteId, row.id, device, appointmentId)).toEqual({
      ok: true,
    })
  }

  it('shows what the facility offers online, and nothing it keeps to the desk', async () => {
    const res = await createApp(pool).request(`/api/v1/book/${siteId}`)
    expect(res.status).toBe(200)
    const catalog = (await res.json()) as PublicBookingCatalog
    expect(catalog).toMatchObject({
      siteId,
      siteName: 'Cabinet Test',
      phone: '+223 00 21 00 01',
      address: '1 Avenue Test',
      city: 'Demo',
      timeZone: 'UTC',
      bookingEnabled: true,
      accessInfo: 'Behind the market',
      paymentMethods: ['cash', 'mobile-money'],
      languages: ['fr', 'bm'],
      cancelCutoffHours: 2,
      currency: 'XOF',
    })
    expect(catalog.motives).toEqual([
      {
        id: consult,
        label: 'Consultation',
        durationMinutes: 30,
        audience: 'public',
        clinicianIds: [drAwa, drBah],
        instructions: 'Bring your health booklet.',
        priceXof: 5000,
      },
      {
        id: followUp,
        label: 'Suivi',
        durationMinutes: 15,
        audience: 'returning',
        clinicianIds: [drAwa, drBah],
      },
      { id: long, label: 'Bilan', durationMinutes: 60, audience: 'public', clinicianIds: [drAwa] },
    ])
    expect(catalog.clinicians).toEqual([
      {
        id: drAwa,
        name: 'Dr Awa',
        specialty: 'general-practice',
        languages: ['fr'],
        acceptsNewPatients: true,
      },
      { id: drBah, name: 'Dr Bah', languages: [], acceptsNewPatients: false },
    ])
  })

  it('offers a day’s free times with everyone free then, and only clinicians who take new patients to a new one', async () => {
    const day = utcDayAt(1, '00:00').slice(0, 10)
    const res = await createApp(pool).request(
      `/api/v1/book/${siteId}/availability?motiveId=${consult}&from=${day}&days=1&returning=1`,
    )
    expect(res.status).toBe(200)
    const known = (await res.json()) as Availability
    expect(known.days).toHaveLength(1)
    const slots = known.days[0]?.slots ?? []
    expect(slots[0]).toEqual({
      start: `${day}T08:00:00`,
      end: `${day}T08:30:00`,
      clinicianIds: [drAwa, drBah],
    })
    // Dr Bah receives until noon on a 15-minute grid; Dr Awa until six on a 30-minute one.
    expect(slots.find((s) => s.start === `${day}T11:15:00`)?.clinicianIds).toEqual([drBah])
    expect(slots.find((s) => s.start === `${day}T14:00:00`)?.clinicianIds).toEqual([drAwa])
    expect(slots.at(-1)?.start).toBe(`${day}T17:30:00`)

    const newcomer = await availability({ from: day, returning: false })
    expect(new Set(newcomer.days[0]?.slots.flatMap((s) => s.clinicianIds))).toEqual(new Set([drAwa]))

    const malformed = await createApp(pool).request(
      `/api/v1/book/${siteId}/availability?motiveId=nope&from=${day}`,
    )
    expect(malformed.status).toBe(400)
  })

  it('keeps a follow-up motive to patients the facility already knows', async () => {
    const day = utcDayAt(1, '00:00').slice(0, 10)
    expect(
      await publicAvailability(pool, siteId, {
        motiveId: followUp,
        from: day,
        days: 1,
        returning: false,
      }),
    ).toEqual({ ok: false, code: 'booking.motive_not_found' })
    expect(
      await publicBook(
        pool,
        siteId,
        request(`${day}T09:00:00`, { motiveId: followUp, returning: false }),
      ),
    ).toEqual({ ok: false, code: 'booking.motive_not_found' })
    expect(
      await publicAvailability(pool, siteId, { motiveId: scan, from: day, days: 1, returning: true }),
    ).toEqual({ ok: false, code: 'booking.motive_not_found' })
  })

  it('offers no time during a declared leave, and offers it again around it', async () => {
    const day = utcDayAt(2, '00:00').slice(0, 10)
    await storeLeave(`${day}T13:00:00`, `${day}T14:00:00`)
    expect(await offered(`${day}T12:30:00`)).toBe(true)
    expect(await offered(`${day}T13:00:00`)).toBe(false)
    expect(await offered(`${day}T13:30:00`)).toBe(false)
    expect(await offered(`${day}T14:00:00`)).toBe(true)
    expect(await publicBook(pool, siteId, request(`${day}T13:00:00`, { clinicianId: drAwa }))).toEqual({
      ok: false,
      code: 'booking.slot_taken',
    })
  })

  it('books the first clinician free for "first available", the next one after, then no one', async () => {
    const start = utcDayAt(3, '09:00')
    const first = await book(start)
    expect(first).toMatchObject({
      start,
      end: utcDayAt(3, '09:30'),
      clinicianName: 'Dr Awa',
      motiveLabel: 'Consultation',
      instructions: 'Bring your health booklet.',
    })
    expect(first.confirmationCode).toMatch(/^[A-Z2-9]{8}$/)
    expect(
      (await book(start, { identity: { ...identity, phone: '+223 00 00 00 02' } })).clinicianName,
    ).toBe('Dr Bah')
    expect(
      await publicBook(
        pool,
        siteId,
        request(start, { identity: { ...identity, phone: '+223 00 00 00 03' } }),
      ),
    ).toEqual({ ok: false, code: 'booking.slot_taken' })

    const stored = await pool.query<{ identity_enc: string; phone_hash: string }>(
      `SELECT identity_enc, phone_hash FROM online_bookings WHERE site_id = $1 AND scheduled_start = $2`,
      [siteId, start],
    )
    expect(stored.rows).toHaveLength(2)
    for (const row of stored.rows) {
      expect(row.identity_enc).not.toContain('Traoré')
      // A keyed digest, one per number: never the number itself.
      expect(row.phone_hash).toMatch(/^[0-9a-f]{64}$/)
    }
    expect(stored.rows[0]?.phone_hash).not.toBe(stored.rows[1]?.phone_hash)
  })

  it('refuses a visit that would overlap a longer one booked at another start', async () => {
    // The unique index sees only equal starts; the clinician's lock and the second look see this.
    await book(utcDayAt(4, '10:00'), { motiveId: long, clinicianId: drAwa })
    expect(await offered(utcDayAt(4, '10:30'))).toBe(false)
    expect(
      await publicBook(
        pool,
        siteId,
        request(utcDayAt(4, '10:30'), {
          clinicianId: drAwa,
          identity: { ...identity, phone: '+223 00 00 00 04' },
        }),
      ),
    ).toEqual({ ok: false, code: 'booking.slot_taken' })
    expect(await offered(utcDayAt(4, '11:00'))).toBe(true)
  })

  it('gives one time to one of two patients who book it at the same moment', async () => {
    const start = utcDayAt(5, '15:00')
    const results = await Promise.all(
      ['+223 00 00 00 05', '+223 00 00 00 06'].map((phone) =>
        publicBook(
          pool,
          siteId,
          request(start, { clinicianId: drAwa, identity: { ...identity, phone } }),
        ),
      ),
    )
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, code: 'booking.slot_taken' }])
  })

  it('caps the bookings one phone number holds, however it is typed', async () => {
    // One zero, not two: a bare number that opens with 00 reads as the access prefix.
    const phones = ['+223 09 00 00 09', '09 00 00 09', '0022309000009', '+223 09.00.00.09']
    for (const [i, time] of ['08:00', '09:00', '10:00'].entries()) {
      await book(utcDayAt(6, time), { clinicianId: drAwa, identity: { ...identity, phone: phones[i] } })
    }
    expect(
      await publicBook(
        pool,
        siteId,
        request(utcDayAt(6, '12:00'), {
          clinicianId: drAwa,
          identity: { ...identity, phone: phones[3] },
        }),
      ),
    ).toEqual({ ok: false, code: 'booking.too_many_pending' })
  })

  it('refuses a number the desk barred after repeated no-shows, however it is typed, until lifted', async () => {
    await setBookingBlock(pool, siteId, '+223 02 00 00 20', true)
    expect(
      await publicBook(
        pool,
        siteId,
        request(utcDayAt(8, '09:00'), {
          clinicianId: drAwa,
          identity: { ...identity, phone: '02.00.00.20' },
        }),
      ),
    ).toEqual({ ok: false, code: 'booking.blocked' })
    await setBookingBlock(pool, siteId, '02 00 00 20', false)
    expect(
      (
        await publicBook(
          pool,
          siteId,
          request(utcDayAt(8, '09:00'), {
            clinicianId: drAwa,
            identity: { ...identity, phone: '02.00.00.20' },
          }),
        )
      ).ok,
    ).toBe(true)
  })

  it('points to the next day with a free time when the requested days have none', async () => {
    const day = utcDayAt(7, '00:00').slice(0, 10)
    await storeLeave(`${day}T00:00:00`, `${utcDayAt(8, '00:00')}`)
    const week = await availability({ from: day, motiveId: long })
    expect(week.days).toEqual([{ date: day, slots: [] }])
    expect(week.nextAvailable).toBe(utcDayAt(8, '00:00').slice(0, 10))
    expect(week.lastDate).toBe(utcDayAt(13, '00:00').slice(0, 10))
  })

  it('refuses a time past the horizon', async () => {
    expect(await publicBook(pool, siteId, request(utcDayAt(14, '09:00')))).toEqual({
      ok: false,
      code: 'booking.unavailable',
    })
  })

  it('hands the desk the motive, the patient’s answers and their identity', async () => {
    const start = utcDayAt(9, '09:00')
    const accepted = await book(start, {
      clinicianId: drAwa,
      returning: false,
      smsReminders: true,
      identity: { family: 'Keita', given: 'Moussa', phone: '+223 00 00 00 10', reason: 'Toux' },
    })
    const row = (await listStaffBookings(pool, siteId, 'device-a')).find(
      (b) => b.confirmationCode === accepted.confirmationCode,
    )
    expect(row).toMatchObject({
      practitionerId: drAwa,
      motiveId: consult,
      start,
      end: utcDayAt(9, '09:30'),
      returning: false,
      smsReminders: true,
      identity: { family: 'Keita', given: 'Moussa', phone: '+223 00 00 00 10', reason: 'Toux' },
    })
  })

  it('hands the desk a relative’s booking with who booked it', async () => {
    const start = utcDayAt(9, '10:00')
    const accepted = await book(start, {
      clinicianId: drAwa,
      returning: false,
      smsReminders: false,
      identity: {
        family: 'Keita',
        given: 'Fanta',
        phone: '+223 00 00 00 11',
        birthDate: '2021-03-02',
        bookedBy: { family: 'Keita', given: 'Moussa' },
      },
    })
    const row = (await listStaffBookings(pool, siteId, 'device-a')).find(
      (b) => b.confirmationCode === accepted.confirmationCode,
    )
    expect(row?.identity).toEqual({
      family: 'Keita',
      given: 'Fanta',
      phone: '+223 00 00 00 11',
      birthDate: '2021-03-02',
      bookedBy: { family: 'Keita', given: 'Moussa' },
    })
  })

  it('lets one desk claim the booking, and the next desk only after the claim lapses', async () => {
    const start = utcDayAt(9, '10:30')
    const accepted = await book(start, {
      clinicianId: drAwa,
      identity: { ...identity, phone: '+223 00 00 00 11' },
    })
    const row = (await listStaffBookings(pool, siteId, 'device-a')).find(
      (b) => b.confirmationCode === accepted.confirmationCode,
    )
    if (!row) throw new Error('booked row missing from the staff list')

    expect(await claimBooking(pool, siteId, row.id, 'device-a')).toEqual({ ok: true })
    expect((await claimBooking(pool, siteId, row.id, 'device-b')).ok).toBe(false)
    expect((await listStaffBookings(pool, siteId, 'device-b')).some((b) => b.id === row.id)).toBe(false)
    expect((await markBookingImported(pool, siteId, row.id, 'device-b')).ok).toBe(false)

    await pool.query(
      `UPDATE online_bookings SET claimed_until = now() - interval '1 minute' WHERE id = $1`,
      [row.id],
    )
    expect((await listStaffBookings(pool, siteId, 'device-b')).some((b) => b.id === row.id)).toBe(true)
    expect(await claimBooking(pool, siteId, row.id, 'device-b')).toEqual({ ok: true })
    expect(await releaseBookingClaim(pool, siteId, row.id, 'device-b')).toEqual({ ok: true })
    expect(await claimBooking(pool, siteId, row.id, 'device-a')).toEqual({ ok: true })
    expect(await markBookingImported(pool, siteId, row.id, 'device-a')).toEqual({ ok: true })
    expect((await listStaffBookings(pool, siteId, 'device-a')).some((b) => b.id === row.id)).toBe(false)
  })

  /**
   * An imported booking's occupancy must follow the appointment it became, not stay counted busy
   * and kept in the unique index forever: cancelling that appointment must free its time back.
   */
  it('gives the time back when the appointment an import became is cancelled', async () => {
    const start = utcDayAt(10, '11:00')
    const { confirmationCode: code } = await book(start, {
      clinicianId: drAwa,
      identity: { ...identity, phone: '+223 00 00 00 13' },
    })
    await importAs(code, 'device-imp')
    // Imported, but the appointment has not reached the server yet: the row still holds the slot.
    expect(await offered(start)).toBe(false)

    const appointmentId = randomUUID()
    await storeAppointment(appointmentId, {
      scheduledStart: start,
      status: 'booked',
      notes: `online:${code}`,
    })
    expect(await offered(start)).toBe(false)

    await storeAppointment(appointmentId, {
      scheduledStart: start,
      status: 'cancelled',
      notes: `online:${code}`,
    })
    expect(await offered(start)).toBe(true)
  })

  it('follows a rescheduled appointment named at import, not the time first booked', async () => {
    const booked = utcDayAt(11, '14:00')
    const moved = utcDayAt(11, '15:30')
    const { confirmationCode: code } = await book(booked, {
      clinicianId: drAwa,
      identity: { ...identity, phone: '+223 00 00 00 14' },
    })
    const appointmentId = randomUUID()
    await importAs(code, 'device-imp', appointmentId)
    await storeAppointment(appointmentId, { scheduledStart: moved, status: 'booked' })
    expect(await offered(booked)).toBe(true)
    expect(await offered(moved)).toBe(false)
  })

  it('books through the route, and names the field a malformed request got wrong', async () => {
    const app = createApp(pool)
    const created = await app.request(`/api/v1/book/${siteId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        request(utcDayAt(12, '09:00'), { identity: { ...identity, phone: '+223 00 00 00 15' } }),
      ),
    })
    expect(created.status).toBe(201)
    expect(((await created.json()) as AcceptedBooking).clinicianName).toBe('Dr Awa')

    const malformed = await app.request(`/api/v1/book/${siteId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request(utcDayAt(12, '09:30')), start: 'tomorrow' }),
    })
    expect(malformed.status).toBe(400)
    expect(((await malformed.json()) as { errors?: { field: string }[] }).errors?.[0]?.field).toBe(
      'start',
    )
  })

  it('the import route takes the appointment id in its body, and refuses a malformed one', async () => {
    const { confirmationCode: code } = await book(utcDayAt(12, '16:30'), {
      clinicianId: drAwa,
      identity: { ...identity, phone: '+223 00 00 00 16' },
    })
    const device = randomUUID()
    const token = newToken()
    await pool.query(
      `INSERT INTO devices (id, site_id, label, token_hash, expires_at, user_id)
       VALUES ($1, $2, 'Accueil', $3, $4, $5)`,
      [device, siteId, hashToken(token), deviceTokenExpiry(), secretaryId],
    )
    const person = await mintPersonSession({ userId: secretaryId, siteId, deviceId: device })
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      [PERSON_SESSION_HEADER]: person.token,
    }
    const row = (await listStaffBookings(pool, siteId, device)).find((b) => b.confirmationCode === code)
    if (!row) throw new Error('booked row missing from the staff list')
    const app = createApp(pool)
    const claim = await app.request(`/api/v1/facility/online-bookings/${row.id}/claim`, {
      method: 'POST',
      headers,
    })
    expect(claim.status).toBe(200)
    const malformed = await app.request(`/api/v1/facility/online-bookings/${row.id}/import`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ appointmentId: 'not-a-uuid' }),
    })
    expect(malformed.status).toBe(400)
    const appointmentId = randomUUID()
    const imported = await app.request(`/api/v1/facility/online-bookings/${row.id}/import`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ appointmentId }),
    })
    expect(imported.status).toBe(200)
    const stored = await pool.query<{ status: string; appointment_id: string | null }>(
      'SELECT status, appointment_id FROM online_bookings WHERE id = $1',
      [row.id],
    )
    expect(stored.rows[0]).toEqual({ status: 'imported', appointment_id: appointmentId })
  })

  it('refuses site B from claiming or listing a booking that belongs to site A (cross-tenant IDOR)', async () => {
    const siteB = `book-b-${randomUUID().slice(0, 8)}`
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status, verified_at)
       VALUES ($1, 'Cabinet B', 'BKB', 'active', now())`,
      [siteB],
    )
    try {
      const { confirmationCode } = await book(utcDayAt(13, '12:00'), {
        clinicianId: drAwa,
        identity: { ...identity, phone: '+223 00 00 00 17' },
      })
      const row = (await listStaffBookings(pool, siteId, 'device-a')).find(
        (b) => b.confirmationCode === confirmationCode,
      )
      if (!row) throw new Error('booking missing on site A')

      // Same booking id, wrong tenant context: RLS + site_id predicate must hide and refuse.
      expect(await listStaffBookings(pool, siteB, 'device-b')).toEqual([])
      expect((await claimBooking(pool, siteB, row.id, 'device-b')).ok).toBe(false)
      expect((await markBookingImported(pool, siteB, row.id, 'device-b')).ok).toBe(false)
    } finally {
      await pool.query('DELETE FROM sites WHERE id = $1', [siteB])
    }
  })

  it('stops taking bookings when the facility closes online booking', async () => {
    await pool.query(`UPDATE sites SET config = $2::jsonb WHERE id = $1`, [
      siteId,
      JSON.stringify({ ...config, booking: { ...config.booking, enabled: false } }),
    ])
    try {
      const res = await createApp(pool).request(`/api/v1/book/${siteId}`)
      expect(((await res.json()) as PublicBookingCatalog).bookingEnabled).toBe(false)
      expect(await publicBook(pool, siteId, request(utcDayAt(13, '09:00')))).toEqual({
        ok: false,
        code: 'booking.closed',
      })
    } finally {
      await pool.query(`UPDATE sites SET config = $2::jsonb WHERE id = $1`, [
        siteId,
        JSON.stringify(config),
      ])
    }
  })
})

describe('public patient booking — facilities that cannot take bookings', () => {
  const pool = createPool()
  const sites: string[] = []

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    await requireDatabase(pool)
    await runMigrations(pool)
  })

  afterAll(async () => {
    for (const id of sites) {
      await pool.query('DELETE FROM entities WHERE site_id = $1', [id])
      await pool.query('DELETE FROM facility_users WHERE site_id = $1', [id])
      await pool.query('DELETE FROM sites WHERE id = $1', [id])
    }
    await pool.end()
  })

  async function site(verified: boolean, config: Record<string, unknown>): Promise<string> {
    const id = `nobook-${randomUUID().slice(0, 8)}`
    sites.push(id)
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status, verified_at, config)
       VALUES ($1, 'Cabinet', 'NBK', 'active', ${verified ? 'now()' : 'NULL'}, $2::jsonb)`,
      [id, JSON.stringify(config)],
    )
    return id
  }

  it('refuses times while the practice has not said which time zone it lives in', async () => {
    const id = await site(true, {})
    const doctor = randomUUID()
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, 'medecin', 'Dr Zone', 'Physician', '{}')`,
      [id, doctor],
    )
    const motiveId = await seedBookableClinician(pool, id, doctor)
    const catalog = await createApp(pool).request(`/api/v1/book/${id}`)
    expect(((await catalog.json()) as PublicBookingCatalog).bookingEnabled).toBe(false)
    const res = await createApp(pool).request(
      `/api/v1/book/${id}/availability?motiveId=${motiveId}&from=${utcDayAt(1, '00:00').slice(0, 10)}`,
    )
    expect(res.status).toBe(409)
    expect(((await res.json()) as { code?: string }).code).toBe('booking.not_configured')
  })

  it('takes no booking for a facility that did not buy the agenda, and leaves it out of the directory', async () => {
    const city = `Sikasso-${randomUUID().slice(0, 6)}`
    const id = await site(true, {
      timeZone: 'UTC',
      city,
      booking: { ...DEFAULT_BOOKING_POLICY, enabled: true, directoryListed: true },
      moduleEntitlements: 'explicit',
      moduleFlags: { record: true },
    })
    const doctor = randomUUID()
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, 'medecin', 'Dr Dossier', 'Physician', '{}')`,
      [id, doctor],
    )
    const motiveId = await seedBookableClinician(pool, id, doctor)
    const app = createApp(pool)

    const catalog = await app.request(`/api/v1/book/${id}`)
    expect(((await catalog.json()) as PublicBookingCatalog).bookingEnabled).toBe(false)
    const times = await app.request(
      `/api/v1/book/${id}/availability?motiveId=${motiveId}&from=${utcDayAt(1, '00:00').slice(0, 10)}`,
    )
    expect(((await times.json()) as { code?: string }).code).toBe('booking.closed')
    const listed = await app.request(`/api/v1/directory?city=${encodeURIComponent(city)}`)
    expect(((await listed.json()) as { entries: unknown[] }).entries).toEqual([])

    // The same facility with the agenda: the control that the refusals above are the module's.
    await pool.query(`UPDATE sites SET config = config || $2::jsonb WHERE id = $1`, [
      id,
      JSON.stringify({ moduleFlags: { record: true, agenda: true } }),
    ])
    const open = await createApp(pool).request(`/api/v1/book/${id}`)
    expect(((await open.json()) as PublicBookingCatalog).bookingEnabled).toBe(true)
  })

  it('keeps online booking closed when the facility never opened it', async () => {
    const id = await site(true, {
      timeZone: 'UTC',
      moduleEntitlements: 'explicit',
      moduleFlags: { record: true, agenda: true },
    })
    const doctor = randomUUID()
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, 'medecin', 'Dr Fermé', 'Physician', '{}')`,
      [id, doctor],
    )
    await seedBookableClinician(pool, id, doctor)
    const catalog = await createApp(pool).request(`/api/v1/book/${id}`)
    expect(((await catalog.json()) as PublicBookingCatalog).bookingEnabled).toBe(false)
  })

  it('does not answer an unknown practice, and refuses an unverified one', async () => {
    expect((await createApp(pool).request('/api/v1/book/no-such-practice')).status).toBe(404)
    const id = await site(false, { timeZone: 'UTC' })
    const res = await createApp(pool).request(`/api/v1/book/${id}`)
    expect(res.status).toBe(403)
    expect(((await res.json()) as { code?: string }).code).toBe('site.unverified')
  })
})

/**
 * Only a confirmation-code collision is retried. Retrying on every unique violation would let any
 * other fault (a primary-key clash, a constraint added later) come back as a second attempt and
 * then a false "slot taken". Sabotage: retry on every 23505 — the second booking answers
 * `booking.slot_taken` instead of failing.
 */
describe('public patient booking — an unexpected duplicate', () => {
  const pool = createPool()
  const siteId = `dup-${randomUUID().slice(0, 8)}`
  const practitionerId = randomUUID()
  let motiveId = ''
  // Test-only: one booking per site, so the second insert of this site breaks a unique constraint
  // that is neither the slot nor the confirmation code. Partial on this site: no other suite sees it.
  const index = `online_bookings_${siteId.replace('-', '_')}_one`

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    await requireDatabase(pool)
    await runMigrations(pool)
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status, verified_at, config)
       VALUES ($1, 'Cabinet Doublon', 'DUP', 'active', now(), $2::jsonb)`,
      [
        siteId,
        JSON.stringify({
          timeZone: 'UTC',
          booking: { ...DEFAULT_BOOKING_POLICY, enabled: true },
        }),
      ],
    )
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, 'medecin', 'Dr Doublon', 'Physician', '{}')`,
      [siteId, practitionerId],
    )
    motiveId = await seedBookableClinician(pool, siteId, practitionerId)
    await pool.query(
      `CREATE UNIQUE INDEX ${index} ON online_bookings (site_id) WHERE site_id = '${siteId}'`,
    )
  })

  afterAll(async () => {
    await pool.query(`DROP INDEX IF EXISTS ${index}`)
    await pool.query('DELETE FROM online_bookings WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM entities WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM facility_users WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM sites WHERE id = $1', [siteId])
    await pool.end()
  })

  it('surfaces a unique violation on another constraint instead of retrying it', async () => {
    const booking = (start: string): BookingRequest => ({
      motiveId,
      start,
      returning: false,
      smsReminders: false,
      identity,
    })
    expect((await publicBook(pool, siteId, booking(utcDayAt(1, '09:00')))).ok).toBe(true)
    await expect(publicBook(pool, siteId, booking(utcDayAt(1, '10:00')))).rejects.toMatchObject({
      code: '23505',
      constraint: index,
    })
    const { rows } = await pool.query('SELECT 1 FROM online_bookings WHERE site_id = $1', [siteId])
    expect(rows).toHaveLength(1)
  })
})
