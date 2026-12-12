import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { AccountAppointmentsResponse, BookingRequest } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { claimBooking, listStaffBookings, markBookingImported } from '../booking/service.js'
import { requirePayloadKeyring } from '../config.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'
import { createPool, databaseUrl, runMigrations } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import {
  bookableSiteConfig,
  seedBookableClinician,
  storeIndexedAppointment,
  utcDayAt,
} from '../test/bookingFixture.js'
import { ECOSYSTEM_SESSION_HEADER, mintEcosystemSession } from './session.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()

describe('the account lists its appointments across establishments', () => {
  const pool = createPool()
  // A facility, a person and a linked chart of their own for each test: no test sees another's.
  let siteId = ''
  const doctor = randomUUID()
  let person = ''
  let patientId = ''
  let motiveId = ''
  let session = ''

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    await requireDatabase(pool)
    await runMigrations(pool)
  })

  beforeEach(async () => {
    siteId = `acct-${randomUUID().slice(0, 8)}`
    person = randomUUID()
    patientId = randomUUID()
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status, verified_at, config)
       VALUES ($1, 'Cabinet Compte', 'ACC', 'active', now(), $2::jsonb)`,
      [siteId, JSON.stringify(bookableSiteConfig())],
    )
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, 'awa', 'Dr Awa', 'Physician', '{}')`,
      [siteId, doctor],
    )
    await pool.query(
      `INSERT INTO persons (id, login, display_name, password_hash) VALUES ($1, $2, 'Awa', '{}')`,
      [person, `acct-${person.slice(0, 8)}`],
    )
    await pool.query(`INSERT INTO patient_links (person_id, site_id, patient_id) VALUES ($1, $2, $3)`, [
      person,
      siteId,
      patientId,
    ])
    motiveId = await seedBookableClinician(pool, siteId, doctor)
    session = (await mintEcosystemSession(person)).token
  })

  afterAll(async () => {
    await pool.end()
  })

  async function bookSignedIn(start: string, token: string | null): Promise<number> {
    const request: BookingRequest = {
      motiveId,
      start,
      returning: true,
      smsReminders: false,
      identity: {
        family: 'Diallo',
        given: 'Awa',
        phone: `+223 00 00 0${Math.floor(Math.random() * 9)} 0${Math.floor(Math.random() * 9)}`,
      },
    }
    const res = await createApp(pool).request(`/api/v1/book/${siteId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { [ECOSYSTEM_SESSION_HEADER]: token } : {}),
      },
      body: JSON.stringify(request),
    })
    return res.status
  }

  async function listed(): Promise<AccountAppointmentsResponse['appointments']> {
    const res = await createApp(pool).request('/api/v1/ecosystem/appointments', {
      headers: { [ECOSYSTEM_SESSION_HEADER]: session },
    })
    expect(res.status).toBe(200)
    return ((await res.json()) as AccountAppointmentsResponse).appointments
  }

  it('shows a booking made signed in, with its manage link, and the linked chart’s appointment', async () => {
    expect(await bookSignedIn(utcDayAt(2, '09:00'), session)).toBe(201)
    // A stale session never refuses a booking: it just does not land in the account.
    expect(await bookSignedIn(utcDayAt(2, '10:00'), 'not-a-session')).toBe(201)
    const appointmentId = randomUUID()
    await storeIndexedAppointment(pool, siteId, appointmentId, {
      patientId,
      practitionerId: doctor,
      scheduledStart: utcDayAt(3, '11:00'),
      scheduledEnd: utcDayAt(3, '11:30'),
      status: 'booked',
    })
    await pool.query(`UPDATE agenda_index SET subject_id = $3 WHERE site_id = $1 AND entity_id = $2`, [
      siteId,
      appointmentId,
      patientId,
    ])

    const appointments = await listed()
    expect(
      appointments.map((a) => [a.start, a.clinicianName, a.status, Boolean(a.manageToken)]),
    ).toEqual([
      [utcDayAt(2, '09:00'), 'Dr Awa', 'booked', true],
      [utcDayAt(3, '11:00'), 'Dr Awa', 'booked', false],
    ])
    expect(appointments[0]).toMatchObject({ siteName: 'Cabinet Compte', motiveLabel: 'Consultation' })
  })

  it('shows the appointments taken before and after its record was merged into another', async () => {
    const survivor = randomUUID()
    const keyring = requirePayloadKeyring()
    const duplicate = { id: patientId, kind: 'Patient', patientId, del: 1, mergedInto: survivor }
    await pool.query(
      `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, subject_id, deleted_at)
       VALUES ($1::uuid, $2, 'Patient', $3, 1, '000000000000001:00001:acct', $1::uuid::text, now())`,
      [patientId, siteId, JSON.stringify(encryptPayload(keyring, siteId, duplicate))],
    )
    for (const [subject, hour] of [
      [patientId, '09:00'],
      [survivor, '10:00'],
    ]) {
      const appointmentId = randomUUID()
      await storeIndexedAppointment(pool, siteId, appointmentId, {
        patientId: subject,
        practitionerId: doctor,
        scheduledStart: utcDayAt(3, hour),
        scheduledEnd: utcDayAt(3, hour.replace(':00', ':30')),
        status: 'booked',
      })
      await pool.query(`UPDATE agenda_index SET subject_id = $3 WHERE site_id = $1 AND entity_id = $2`, [
        siteId,
        appointmentId,
        subject,
      ])
    }

    expect((await listed()).map((a) => a.start)).toEqual([utcDayAt(3, '09:00'), utcDayAt(3, '10:00')])
  })

  it('shows a booking a desk attached to the linked chart once, as its appointment', async () => {
    const start = utcDayAt(4, '09:00')
    expect(await bookSignedIn(start, session)).toBe(201)
    const row = (await listStaffBookings(pool, siteId, 'desk')).find((b) => b.start === start)
    const appointmentId = randomUUID()
    await claimBooking(pool, siteId, row?.id ?? '', 'desk')
    await markBookingImported(pool, siteId, row?.id ?? '', 'desk', appointmentId)
    await storeIndexedAppointment(pool, siteId, appointmentId, {
      patientId,
      practitionerId: doctor,
      scheduledStart: start,
      scheduledEnd: utcDayAt(4, '09:30'),
      status: 'booked',
    })
    await pool.query(`UPDATE agenda_index SET subject_id = $3 WHERE site_id = $1 AND entity_id = $2`, [
      siteId,
      appointmentId,
      patientId,
    ])
    const shown = (await listed()).filter((a) => a.start === start)
    expect(shown).toHaveLength(1)
    expect(shown[0]?.manageToken).toMatch(/^[A-Za-z0-9_-]{22}$/)
  })

  it('journals the read in the establishment, and refuses without a session', async () => {
    await listed()
    const { rows } = await pool.query(
      `SELECT 1 FROM access_audit WHERE site_id = $1 AND action = 'ecosystem.appointments_read'`,
      [siteId],
    )
    expect(rows.length).toBeGreaterThan(0)
    expect((await createApp(pool).request('/api/v1/ecosystem/appointments')).status).toBe(401)
  })
})
