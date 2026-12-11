import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Availability, BookingRequest, ManagedAppointment } from '@kenelafia/api-contract'
import {
  claimBooking,
  listStaffBookings,
  markBookingImported,
  publicAvailability,
  publicBook,
} from './service.js'
import {
  claimPatientAction,
  decidePatientAction,
  listPatientActions,
  manageCancel,
  managedView,
  manageMove,
} from './manage.js'
import { purgeExpiredManageLinks, purgeOldBookings } from './retention.js'
import { createApp } from '../app.js'
import { createPool, databaseUrl, runMigrations, withTenant } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import { seedBookableClinician, storeIndexedAppointment, utcDayAt } from '../test/bookingFixture.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()

describe('a patient manages their appointment through the link', () => {
  const pool = createPool()
  const siteId = `manage-${randomUUID().slice(0, 8)}`
  const doctor = randomUUID()
  let motiveId = ''
  const config = {
    timeZone: 'UTC',
    address: '1 Avenue Test',
    booking: {
      enabled: true,
      horizonDays: 14,
      minLeadMinutes: 0,
      cancelCutoffHours: 2,
      directoryListed: false,
      accessInfo: 'Behind the market',
      paymentMethods: ['cash'],
      languages: [],
    },
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    await requireDatabase(pool)
    await runMigrations(pool)
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status, verified_at, config)
       VALUES ($1, 'Cabinet Lien', 'LNK', 'active', now(), $2::jsonb)`,
      [siteId, JSON.stringify(config)],
    )
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, 'awa', 'Dr Awa', 'Physician', '{}')`,
      [siteId, doctor],
    )
    motiveId = await seedBookableClinician(pool, siteId, doctor)
  })

  afterAll(async () => {
    await pool.query('DELETE FROM manage_links WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM patient_actions WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM online_bookings WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM agenda_index WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM entities WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM facility_users WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM sites WHERE id = $1', [siteId])
    await pool.end()
  })

  let phone = 0
  /** Book `start` and return the manage token and the booking's code. */
  async function book(start: string): Promise<{ token: string; code: string }> {
    phone += 1
    const request: BookingRequest = {
      motiveId,
      start,
      returning: true,
      smsReminders: false,
      identity: {
        family: 'Diallo',
        given: 'Awa',
        phone: `+223 00 00 01 ${String(phone).padStart(2, '0')}`,
      },
    }
    const result = await publicBook(pool, siteId, request)
    if (!result.ok) throw new Error(result.code)
    expect(result.body.manageToken).toMatch(/^[A-Za-z0-9_-]{22}$/)
    return { token: result.body.manageToken, code: result.body.confirmationCode }
  }

  async function view(token: string): Promise<ManagedAppointment> {
    const result = await managedView(pool, token)
    if (!result.ok) throw new Error(result.code)
    return result.body
  }

  async function offered(start: string): Promise<boolean> {
    const result = await publicAvailability(pool, siteId, {
      motiveId,
      from: start.slice(0, 10),
      days: 1,
      returning: true,
    })
    if (!result.ok) throw new Error(result.code)
    return result.body.days.some((d) => d.slots.some((s) => s.start === start))
  }

  /** The desk attaches the booking; its appointment then reaches the server. */
  async function attach(code: string, start: string, end: string): Promise<string> {
    const row = (await listStaffBookings(pool, siteId, 'desk')).find((b) => b.confirmationCode === code)
    if (!row) throw new Error('booking missing')
    const appointmentId = randomUUID()
    expect(await claimBooking(pool, siteId, row.id, 'desk')).toEqual({ ok: true })
    expect(await markBookingImported(pool, siteId, row.id, 'desk', appointmentId)).toEqual({ ok: true })
    await storeIndexedAppointment(pool, siteId, appointmentId, {
      practitionerId: doctor,
      scheduledStart: start,
      scheduledEnd: end,
      status: 'booked',
    })
    return appointmentId
  }

  it('shows the appointment, never a chart, and until when it can change online', async () => {
    const start = utcDayAt(2, '09:00')
    const { token, code } = await book(start)
    const res = await createApp(pool).request(`/api/v1/manage/${token}`)
    expect(res.status).toBe(200)
    expect((await res.json()) as ManagedAppointment).toEqual({
      siteId,
      siteName: 'Cabinet Lien',
      address: '1 Avenue Test',
      timeZone: 'UTC',
      accessInfo: 'Behind the market',
      start,
      end: utcDayAt(2, '09:30'),
      clinicianId: doctor,
      clinicianName: 'Dr Awa',
      motiveId,
      motiveLabel: 'Consultation',
      confirmationCode: code,
      status: 'booked',
      changeUntil: utcDayAt(2, '07:00'),
    })
  })

  it('answers an unknown, a malformed and an expired link alike', async () => {
    const { token } = await book(utcDayAt(2, '10:00'))
    expect((await createApp(pool).request(`/api/v1/manage/${'x'.repeat(22)}`)).status).toBe(404)
    expect((await createApp(pool).request('/api/v1/manage/short')).status).toBe(404)
    await pool.query(
      `UPDATE manage_links SET expires_at = now() - interval '1 minute' WHERE site_id = $1 AND booking_id =
         (SELECT booking_id FROM manage_links WHERE site_id = $1 ORDER BY created_at DESC LIMIT 1)`,
      [siteId],
    )
    expect(await managedView(pool, token)).toEqual({ ok: false, code: 'manage.not_found' })
  })

  it('cancels a booking no desk has attached, and the time is free at once', async () => {
    const start = utcDayAt(3, '09:00')
    const { token } = await book(start)
    expect(await offered(start)).toBe(false)
    const res = await createApp(pool).request(`/api/v1/manage/${token}/cancel`, { method: 'POST' })
    expect(res.status).toBe(200)
    expect(((await res.json()) as ManagedAppointment).status).toBe('cancelled')
    expect(await offered(start)).toBe(true)
    expect(await manageCancel(pool, token)).toEqual({ ok: false, code: 'manage.too_late' })
  })

  it('moves a booking no desk has attached to another free time', async () => {
    const from = utcDayAt(3, '10:00')
    const to = utcDayAt(3, '11:00')
    const { token } = await book(from)
    const moved = await manageMove(pool, token, to)
    expect(moved).toMatchObject({
      ok: true,
      body: { start: to, end: utcDayAt(3, '11:30'), status: 'booked' },
    })
    expect(await offered(from)).toBe(true)
    expect(await offered(to)).toBe(false)
    expect(await manageMove(pool, token, utcDayAt(3, '11:00'))).toEqual({
      ok: true,
      body: expect.anything(),
    })
  })

  it('asks the desk to cancel an appointment it holds, freeing the time while it waits', async () => {
    const start = utcDayAt(4, '09:00')
    const { token, code } = await book(start)
    const appointmentId = await attach(code, start, utcDayAt(4, '09:30'))
    expect(await offered(start)).toBe(false)

    const cancelled = await manageCancel(pool, token)
    expect(cancelled).toMatchObject({
      ok: true,
      body: { status: 'booked', pending: { kind: 'cancel' }, changeUntil: null },
    })
    expect(await offered(start)).toBe(true)
    expect(await manageMove(pool, token, utcDayAt(4, '10:00'))).toEqual({
      ok: false,
      code: 'manage.pending',
    })

    const [action] = (await listPatientActions(pool, siteId, 'desk-a')).filter(
      (a) => a.appointmentId === appointmentId,
    )
    expect(action).toMatchObject({ kind: 'cancel', appointmentId })
    expect(await claimPatientAction(pool, siteId, action.id, 'desk-a')).toEqual({ ok: true })
    expect((await claimPatientAction(pool, siteId, action.id, 'desk-b')).ok).toBe(false)
    expect(await decidePatientAction(pool, siteId, action.id, 'desk-a', { applied: true })).toEqual({
      ok: true,
    })
    // The desk's cancellation reaches the server with its next push.
    await storeIndexedAppointment(pool, siteId, appointmentId, {
      practitionerId: doctor,
      scheduledStart: start,
      scheduledEnd: utcDayAt(4, '09:30'),
      status: 'cancelled',
    })
    expect((await view(token)).status).toBe('cancelled')
    expect(await offered(start)).toBe(true)
  })

  it('asks the desk to move an appointment it holds, holding the new time meanwhile', async () => {
    const start = utcDayAt(5, '09:00')
    const target = utcDayAt(5, '14:00')
    const { token, code } = await book(start)
    const appointmentId = await attach(code, start, utcDayAt(5, '09:30'))

    const moved = await manageMove(pool, token, target)
    expect(moved).toMatchObject({
      ok: true,
      body: { start, pending: { kind: 'move', start: target, end: utcDayAt(5, '14:30') } },
    })
    expect(await offered(start)).toBe(true)
    expect(await offered(target)).toBe(false)

    const [action] = (await listPatientActions(pool, siteId, 'desk-a')).filter(
      (a) => a.appointmentId === appointmentId,
    )
    expect(action).toMatchObject({
      kind: 'move',
      start: target,
      end: utcDayAt(5, '14:30'),
      practitionerId: doctor,
    })
    expect(await claimPatientAction(pool, siteId, action.id, 'desk-a')).toEqual({ ok: true })
    expect(
      await decidePatientAction(pool, siteId, action.id, 'desk-a', { rejected: 'unavailable' }),
    ).toEqual({ ok: true })
    // Refused: the appointment keeps its time, and the patient may ask again.
    expect(await offered(start)).toBe(false)
    expect(await offered(target)).toBe(true)
    expect((await view(token)).changeUntil).toBe(utcDayAt(5, '07:00'))
  })

  it('shows a change the desk has not applied, before the appointment reaches the server', async () => {
    // The desk attached the booking; its appointment is still on the workstation, not yet pushed.
    const start = utcDayAt(8, '09:00')
    const target = utcDayAt(8, '14:00')
    const moving = await book(start)
    const row = (await listStaffBookings(pool, siteId, 'desk')).find(
      (b) => b.confirmationCode === moving.code,
    )
    if (!row) throw new Error('booking missing')
    expect(await claimBooking(pool, siteId, row.id, 'desk')).toEqual({ ok: true })
    expect(await markBookingImported(pool, siteId, row.id, 'desk', randomUUID())).toEqual({ ok: true })

    const pendingMove = { kind: 'move', start: target, end: utcDayAt(8, '14:30') }
    expect(await manageMove(pool, moving.token, target)).toMatchObject({
      ok: true,
      body: { start, pending: pendingMove, changeUntil: null },
    })
    // Opened again, the link still says what waits for the desk.
    expect(await view(moving.token)).toMatchObject({ start, status: 'booked', pending: pendingMove })

    const cancelling = await book(utcDayAt(8, '10:00'))
    const other = (await listStaffBookings(pool, siteId, 'desk')).find(
      (b) => b.confirmationCode === cancelling.code,
    )
    if (!other) throw new Error('booking missing')
    expect(await claimBooking(pool, siteId, other.id, 'desk')).toEqual({ ok: true })
    expect(await markBookingImported(pool, siteId, other.id, 'desk', randomUUID())).toEqual({
      ok: true,
    })
    expect((await manageCancel(pool, cancelling.token)).ok).toBe(true)
    expect(await view(cancelling.token)).toMatchObject({ status: 'booked', pending: { kind: 'cancel' } })
  })

  it('refuses a change past the facility’s cutoff, and one while a desk is attaching the booking', async () => {
    const { token, code } = await book(utcDayAt(6, '09:00'))
    await pool.query(`UPDATE sites SET config = $2::jsonb WHERE id = $1`, [
      siteId,
      JSON.stringify({ ...config, booking: { ...config.booking, cancelCutoffHours: 72 } }),
    ])
    try {
      const late = await book(utcDayAt(1, '09:00'))
      expect((await view(late.token)).changeUntil).toBeNull()
      expect(await manageCancel(pool, late.token)).toEqual({ ok: false, code: 'manage.too_late' })
    } finally {
      await pool.query(`UPDATE sites SET config = $2::jsonb WHERE id = $1`, [
        siteId,
        JSON.stringify(config),
      ])
    }
    const row = (await listStaffBookings(pool, siteId, 'desk')).find((b) => b.confirmationCode === code)
    await claimBooking(pool, siteId, row?.id ?? '', 'desk')
    expect(await manageCancel(pool, token)).toEqual({ ok: false, code: 'manage.busy' })
  })

  it('offers a move only the times the same clinician has free for the same motive', async () => {
    const start = utcDayAt(7, '09:00')
    const { token } = await book(start)
    const res = await createApp(pool).request(
      `/api/v1/manage/${token}/availability?from=${start.slice(0, 10)}&days=1`,
    )
    expect(res.status).toBe(200)
    const week = (await res.json()) as Availability
    const slots = week.days[0]?.slots ?? []
    // Its own time is offered back (the patient may keep it), and every time names the clinician.
    expect(slots.some((s) => s.start === start)).toBe(true)
    expect(new Set(slots.flatMap((s) => s.clinicianIds))).toEqual(new Set([doctor]))
  })

  it('forgets a booking a month after its time, and a link once it expires', async () => {
    const recent = await book(utcDayAt(6, '16:30'))
    const old = randomUUID()
    await withTenant(pool, siteId, (client) =>
      client.query(
        `INSERT INTO online_bookings
           (id, site_id, practitioner_user_id, scheduled_start, scheduled_end, status, confirmation_code, identity_enc)
         VALUES ($1, $2, $3, $4, $5, 'cancelled', 'OLDCODE2', 'x')`,
        [old, siteId, doctor, utcDayAt(-40, '09:00'), utcDayAt(-40, '09:30')],
      ),
    )
    await pool.query(
      `INSERT INTO manage_links (token_hash, site_id, booking_id, expires_at)
       VALUES ($1, $2, $3, now() - interval '1 day')`,
      [`old-${old}`, siteId, old],
    )
    const purged = await withTenant(pool, siteId, (client) =>
      purgeOldBookings(client, siteId, new Date()),
    )
    expect(purged).toBeGreaterThanOrEqual(1)
    expect(await purgeExpiredManageLinks(pool, new Date())).toBeGreaterThanOrEqual(1)
    const left = await withTenant(pool, siteId, (client) =>
      client.query('SELECT 1 FROM online_bookings WHERE id = $1', [old]),
    )
    expect(left.rowCount).toBe(0)
    // A recent booking stays.
    expect((await listStaffBookings(pool, siteId, 'desk-z')).map((b) => b.confirmationCode)).toContain(
      recent.code,
    )
  })
})
