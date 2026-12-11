/**
 * Patient self-booking HTTP.
 *
 * `/api/v1/book` is public on purpose. It is not a facility-data read: the response is what the
 * facility publishes — its name and contact, its visit motives, the clinicians' display names —
 * and free times. It never returns another patient's chart. The person-session rule
 * covers `/sync` and `/facility`; this group sits outside both, and the staff import lives on
 * `/facility` where that rule applies.
 */
import { Hono } from 'hono'
import type pg from 'pg'
import {
  AVAILABILITY_MAX_DAYS,
  isIsoDate,
  isManageToken,
  isWallClock,
  isUuidV4,
  parseBookingRequest,
  parseDirectoryQuery,
  type OnlineBookingImportRequest,
} from '@kenelafia/api-contract'
import {
  clientIpFromRequest,
  bookingReadRateLimiter,
  bookingWriteRateLimiter,
} from '../runtime/rateLimit.js'
import { problem, validationProblem } from '../runtime/problem.js'
import { requirePermission, getAuth } from '../auth/auth.js'
import { optionalEcosystemPerson } from '../ecosystem/session.js'
import { directoryCities, searchDirectory } from './directory.js'
import {
  claimPatientAction,
  decidePatientAction,
  listPatientActions,
  manageAvailability,
  manageCancel,
  managedView,
  manageEarlier,
  manageMove,
  manageSmsStop,
} from './manage.js'
import {
  claimBooking,
  listStaffBookings,
  markBookingImported,
  publicBook,
  publicAvailability,
  publicCatalog,
  releaseBookingClaim,
  setBookingBlock,
} from './service.js'

const SITE_ID = /^[A-Za-z0-9_-]{1,80}$/

function limited(
  c: Parameters<typeof problem>[0],
  bucket: ReturnType<typeof bookingReadRateLimiter.take>,
): Response | undefined {
  if (bucket.allowed) return undefined
  c.header('Retry-After', String(bucket.retryAfterSec))
  return problem(c, 'rate.limited')
}

export function createPublicBookingRoutes(pool: pg.Pool): Hono {
  const book = new Hono()

  book.get('/:siteId/availability', async (c) => {
    const ip = clientIpFromRequest(c.req.raw.headers)
    const refused = limited(c, bookingReadRateLimiter.take(`book-read:${ip}`))
    if (refused) return refused
    const siteId = c.req.param('siteId')
    if (!SITE_ID.test(siteId)) return problem(c, 'site.not_found')
    const motiveId = c.req.query('motiveId') ?? ''
    const clinicianId = c.req.query('clinicianId')
    const from = c.req.query('from') ?? ''
    const days = Number(c.req.query('days') ?? AVAILABILITY_MAX_DAYS)
    const returning = c.req.query('returning') === '1'
    if (!isUuidV4(motiveId)) {
      return validationProblem(c, [{ field: 'motiveId', code: 'validation.invalid_uuid_v4' }])
    }
    if (clinicianId !== undefined && !isUuidV4(clinicianId)) {
      return validationProblem(c, [{ field: 'clinicianId', code: 'validation.invalid_uuid_v4' }])
    }
    if (!isIsoDate(from))
      return validationProblem(c, [{ field: 'from', code: 'validation.invalid_format' }])
    if (!Number.isInteger(days)) {
      return validationProblem(c, [{ field: 'days', code: 'validation.invalid_format' }])
    }
    const result = await publicAvailability(pool, siteId, {
      motiveId,
      ...(clinicianId !== undefined ? { clinicianId } : {}),
      from,
      days,
      returning,
    })
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  book.get('/:siteId', async (c) => {
    const ip = clientIpFromRequest(c.req.raw.headers)
    const refused = limited(c, bookingReadRateLimiter.take(`book-read:${ip}`))
    if (refused) return refused
    const siteId = c.req.param('siteId')
    if (!SITE_ID.test(siteId)) return problem(c, 'site.not_found')
    const result = await publicCatalog(pool, siteId)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  book.post('/:siteId', async (c) => {
    const ip = clientIpFromRequest(c.req.raw.headers)
    const refused = limited(c, bookingWriteRateLimiter.take(`book-write:${ip}`))
    if (refused) return refused
    const siteId = c.req.param('siteId')
    if (!SITE_ID.test(siteId)) return problem(c, 'site.not_found')
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return validationProblem(c, [{ field: 'body', code: 'validation.invalid_type' }])
    }
    const request = parseBookingRequest(raw)
    if (!request.ok) {
      return validationProblem(c, [{ field: request.field, code: 'validation.invalid_format' }])
    }
    const result = await publicBook(pool, siteId, request.value, await optionalEcosystemPerson(c, pool))
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body, 201)
  })

  return book
}

/**
 * The public directory of facilities, public like the booking page: it lists only the
 * facilities that chose to appear, with what their own public page shows.
 */
export function createDirectoryRoutes(pool: pg.Pool): Hono {
  const directory = new Hono()
  directory.get('/cities', async (c) => {
    const ip = clientIpFromRequest(c.req.raw.headers)
    const refused = limited(c, bookingReadRateLimiter.take(`directory:${ip}`))
    if (refused) return refused
    return c.json(await directoryCities(pool))
  })
  directory.get('/', async (c) => {
    const ip = clientIpFromRequest(c.req.raw.headers)
    const refused = limited(c, bookingReadRateLimiter.take(`directory:${ip}`))
    if (refused) return refused
    const query = parseDirectoryQuery({
      city: c.req.query('city'),
      specialty: c.req.query('specialty'),
      north: c.req.query('north'),
      south: c.req.query('south'),
      east: c.req.query('east'),
      west: c.req.query('west'),
    })
    if (!query) return validationProblem(c, [{ field: 'query', code: 'validation.invalid_format' }])
    return c.json(await searchDirectory(pool, query))
  })
  return directory
}

/**
 * A patient's manage link, public like the booking page: the 22-character token is the
 * only key, and it opens one appointment — never a chart. An unknown and an expired link answer
 * alike.
 */
export function createManageRoutes(pool: pg.Pool): Hono {
  const manage = new Hono()

  const read = (c: Parameters<typeof problem>[0]) =>
    limited(c, bookingReadRateLimiter.take(`manage-read:${clientIpFromRequest(c.req.raw.headers)}`))
  const write = (c: Parameters<typeof problem>[0]) =>
    limited(c, bookingWriteRateLimiter.take(`manage-write:${clientIpFromRequest(c.req.raw.headers)}`))

  manage.get('/:token', async (c) => {
    const refused = read(c)
    if (refused) return refused
    const token = c.req.param('token')
    if (!isManageToken(token)) return problem(c, 'manage.not_found')
    const result = await managedView(pool, token)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  manage.get('/:token/availability', async (c) => {
    const refused = read(c)
    if (refused) return refused
    const token = c.req.param('token')
    if (!isManageToken(token)) return problem(c, 'manage.not_found')
    const from = c.req.query('from') ?? ''
    const days = Number(c.req.query('days') ?? AVAILABILITY_MAX_DAYS)
    if (!isIsoDate(from))
      return validationProblem(c, [{ field: 'from', code: 'validation.invalid_format' }])
    if (!Number.isInteger(days)) {
      return validationProblem(c, [{ field: 'days', code: 'validation.invalid_format' }])
    }
    const result = await manageAvailability(pool, token, from, days)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  manage.post('/:token/cancel', async (c) => {
    const refused = write(c)
    if (refused) return refused
    const token = c.req.param('token')
    if (!isManageToken(token)) return problem(c, 'manage.not_found')
    const result = await manageCancel(pool, token)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  manage.post('/:token/sms-stop', async (c) => {
    const refused = write(c)
    if (refused) return refused
    const token = c.req.param('token')
    if (!isManageToken(token)) return problem(c, 'manage.not_found')
    const result = await manageSmsStop(pool, token)
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true })
  })

  // Ask, or stop asking, to hear of an earlier free time.
  manage.post('/:token/earlier', async (c) => {
    const refused = write(c)
    if (refused) return refused
    const token = c.req.param('token')
    if (!isManageToken(token)) return problem(c, 'manage.not_found')
    const raw: unknown = await c.req.json().catch(() => undefined)
    const wanted = raw && typeof raw === 'object' ? (raw as { wanted?: unknown }).wanted : undefined
    if (typeof wanted !== 'boolean') {
      return validationProblem(c, [{ field: 'wanted', code: 'validation.invalid_type' }])
    }
    const result = await manageEarlier(pool, token, wanted)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  manage.post('/:token/move', async (c) => {
    const refused = write(c)
    if (refused) return refused
    const token = c.req.param('token')
    if (!isManageToken(token)) return problem(c, 'manage.not_found')
    const raw: unknown = await c.req.json().catch(() => undefined)
    const start = raw && typeof raw === 'object' ? (raw as { start?: unknown }).start : undefined
    if (!isWallClock(start))
      return validationProblem(c, [{ field: 'start', code: 'validation.invalid_format' }])
    const result = await manageMove(pool, token, start)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  return manage
}

/** Staff import. Mounted on the authenticated `/facility` group, so the person session applies. */
export function createOnlineBookingStaffRoutes(pool: pg.Pool): Hono {
  const staff = new Hono()

  staff.get('/online-bookings', async (c) => {
    const denied = await requirePermission(c, 'appointment:write')
    if (denied) return denied
    const { siteId, deviceId } = getAuth(c)
    const bookings = await listStaffBookings(pool, siteId, deviceId)
    return c.json({ bookings })
  })

  staff.post('/online-bookings/:bookingId/claim', async (c) => {
    const denied = await requirePermission(c, 'appointment:write')
    if (denied) return denied
    const { siteId, deviceId } = getAuth(c)
    const bookingId = c.req.param('bookingId')
    if (!isUuidV4(bookingId)) return problem(c, 'booking.unavailable')
    const result = await claimBooking(pool, siteId, bookingId, deviceId)
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true })
  })

  staff.post('/online-bookings/:bookingId/release', async (c) => {
    const denied = await requirePermission(c, 'appointment:write')
    if (denied) return denied
    const { siteId, deviceId } = getAuth(c)
    const bookingId = c.req.param('bookingId')
    if (!isUuidV4(bookingId)) return problem(c, 'booking.unavailable')
    const result = await releaseBookingClaim(pool, siteId, bookingId, deviceId)
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true })
  })

  staff.post('/online-bookings/:bookingId/import', async (c) => {
    const denied = await requirePermission(c, 'appointment:write')
    if (denied) return denied
    const { siteId, deviceId } = getAuth(c)
    const bookingId = c.req.param('bookingId')
    if (!isUuidV4(bookingId)) return problem(c, 'booking.unavailable')
    // The body is optional (`OnlineBookingImportRequest`): a workstation that sends none imports
    // exactly as before. One that names the appointment must name a real id.
    const raw: unknown = await c.req.json().catch(() => undefined)
    const named =
      raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as OnlineBookingImportRequest).appointmentId
        : undefined
    if (named !== undefined && (typeof named !== 'string' || !isUuidV4(named))) {
      return validationProblem(c, [{ field: 'appointmentId', code: 'validation.invalid_uuid_v4' }])
    }
    const result = await markBookingImported(pool, siteId, bookingId, deviceId, named)
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true })
  })

  // After repeated no-shows the desk bars a number from online booking, or lifts the bar.
  staff.post('/booking-blocks', async (c) => {
    const denied = await requirePermission(c, 'appointment:write')
    if (denied) return denied
    const raw: unknown = await c.req.json().catch(() => undefined)
    const body = raw && typeof raw === 'object' ? (raw as { phone?: unknown; blocked?: unknown }) : {}
    if (typeof body.phone !== 'string' || !/^[+0-9][0-9 .()-]{5,19}$/.test(body.phone.trim())) {
      return validationProblem(c, [{ field: 'phone', code: 'validation.invalid_format' }])
    }
    if (typeof body.blocked !== 'boolean') {
      return validationProblem(c, [{ field: 'blocked', code: 'validation.invalid_type' }])
    }
    await setBookingBlock(pool, getAuth(c).siteId, body.phone.trim(), body.blocked)
    return c.json({ ok: true })
  })

  // A patient's change to an appointment this facility holds: the workstation claims
  // it, applies it to the sealed appointment, and says how it went.
  staff.get('/patient-actions', async (c) => {
    const denied = await requirePermission(c, 'appointment:write')
    if (denied) return denied
    const { siteId, deviceId } = getAuth(c)
    return c.json({ actions: await listPatientActions(pool, siteId, deviceId) })
  })

  staff.post('/patient-actions/:actionId/claim', async (c) => {
    const denied = await requirePermission(c, 'appointment:write')
    if (denied) return denied
    const { siteId, deviceId } = getAuth(c)
    const actionId = c.req.param('actionId')
    if (!isUuidV4(actionId)) return problem(c, 'booking.unavailable')
    const result = await claimPatientAction(pool, siteId, actionId, deviceId)
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true })
  })

  staff.post('/patient-actions/:actionId/applied', async (c) => {
    const denied = await requirePermission(c, 'appointment:write')
    if (denied) return denied
    const { siteId, deviceId } = getAuth(c)
    const actionId = c.req.param('actionId')
    if (!isUuidV4(actionId)) return problem(c, 'booking.unavailable')
    const result = await decidePatientAction(pool, siteId, actionId, deviceId, { applied: true })
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true })
  })

  staff.post('/patient-actions/:actionId/rejected', async (c) => {
    const denied = await requirePermission(c, 'appointment:write')
    if (denied) return denied
    const { siteId, deviceId } = getAuth(c)
    const actionId = c.req.param('actionId')
    if (!isUuidV4(actionId)) return problem(c, 'booking.unavailable')
    const raw: unknown = await c.req.json().catch(() => undefined)
    const reason = raw && typeof raw === 'object' ? (raw as { reason?: unknown }).reason : undefined
    if (reason !== 'not_found' && reason !== 'not_booked' && reason !== 'unavailable') {
      return validationProblem(c, [{ field: 'reason', code: 'validation.invalid_format' }])
    }
    const result = await decidePatientAction(pool, siteId, actionId, deviceId, { rejected: reason })
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true })
  })

  return staff
}
