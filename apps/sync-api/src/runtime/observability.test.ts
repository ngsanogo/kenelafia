import { afterEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import {
  currentTraceId,
  errorCode,
  errorName,
  log,
  resolveTraceId,
  setContextUser,
  traceMiddleware,
} from './observability.js'

/** Capture the JSON lines `log()` writes, without touching the real stdout. */
function captureLogs(): { lines: () => Record<string, unknown>[]; restore: () => void } {
  const written: string[] = []
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    written.push(String(chunk))
    return true
  })
  return {
    lines: () => written.map((line) => JSON.parse(line) as Record<string, unknown>),
    restore: () => spy.mockRestore(),
  }
}

afterEach(() => vi.restoreAllMocks())

describe('resolveTraceId (W3C Trace Context)', () => {
  it('continues the caller trace when traceparent is valid', () => {
    const traceId = '4bf92f3577b34da6a3ce929d0e0e4736'
    expect(resolveTraceId(`00-${traceId}-00f067aa0ba902b7-01`)).toBe(traceId)
  })

  it('starts a new trace when the header is absent or malformed', () => {
    for (const header of [undefined, '', 'garbage', '00-tooshort-00f067aa0ba902b7-01']) {
      expect(resolveTraceId(header)).toMatch(/^[0-9a-f]{32}$/)
    }
  })

  it('refuses the all-zero trace id, which the spec declares invalid', () => {
    const allZero = '0'.repeat(32)
    const resolved = resolveTraceId(`00-${allZero}-00f067aa0ba902b7-01`)
    expect(resolved).not.toBe(allZero)
    expect(resolved).toMatch(/^[0-9a-f]{32}$/)
  })

  it('gives each new trace a distinct id', () => {
    const ids = new Set(Array.from({ length: 50 }, () => resolveTraceId(undefined)))
    expect(ids.size).toBe(50)
  })
})

describe('log', () => {
  it('emits one JSON line carrying the mandatory fields', async () => {
    const captured = captureLogs()
    const app = new Hono()
    app.use('*', traceMiddleware())
    app.get('/patients', (c) => {
      setContextUser('user-42')
      log('info', 'read_patient_list', { count: 3 })
      return c.text('ok')
    })
    await app.request('/patients', { method: 'GET' })
    captured.restore()

    const [entry] = captured.lines()
    expect(entry).toMatchObject({
      severity: 'info',
      service: 'sync-api',
      event: 'read_patient_list',
      method: 'GET',
      route: '/patients',
      user_id: 'user-42',
      count: 3,
    })
    expect(entry.trace_id).toMatch(/^[0-9a-f]{32}$/)
    expect(Date.parse(String(entry.timestamp))).not.toBeNaN()
  })

  it('stamps every line of a request with the same trace id, across awaits', async () => {
    const captured = captureLogs()
    const app = new Hono()
    app.use('*', traceMiddleware())
    app.get('/x', async (c) => {
      log('info', 'first')
      await new Promise((resolve) => setTimeout(resolve, 5))
      log('info', 'second') // after an await: AsyncLocalStorage must still hold
      return c.text('ok')
    })
    await app.request('/x')
    captured.restore()

    const [first, second] = captured.lines()
    expect(first.trace_id).toBe(second.trace_id)
  })

  it('keeps concurrent requests on separate traces', async () => {
    const captured = captureLogs()
    const app = new Hono()
    app.use('*', traceMiddleware())
    app.get('/x', async (c) => {
      await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 5)))
      log('info', 'handled')
      return c.text('ok')
    })
    await Promise.all([app.request('/x'), app.request('/x'), app.request('/x')])
    captured.restore()

    const traces = new Set(captured.lines().map((l) => l.trace_id))
    expect(traces.size).toBe(3)
  })

  it('leaves ordinary operational fields readable', () => {
    // Over-redaction is its own failure: a log that hides `hostname` or `author`
    // is a log nobody can use during an incident.
    const captured = captureLogs()
    log('info', 'server_started', { hostname: '0.0.0.0', port: 8787, author: 'user-7' })
    captured.restore()
    expect(captured.lines()[0]).toMatchObject({
      hostname: '0.0.0.0',
      port: 8787,
      author: 'user-7',
    })
  })

  it('redacts sensitive values instead of trusting the caller', () => {
    // Health data and credentials must never reach a log line, even when a
    // future call site passes them in by mistake.
    const captured = captureLogs()
    log('warn', 'login_failed', {
      username: 'fatoumata',
      password: 'hunter2',
      enroll_token: 'tok_live_abc',
      passwordHash: 'pbkdf2$...',
      patientName: 'DIARRA Fatoumata',
      family: 'Konaté',
      given: ['Awa'],
      birthDate: '1990-01-01',
      diagnosis: 'ICD-10 U99.0',
      readableId: 'CSK-0001',
      payload: { diagnosis: 'ICD-10 U99.0' },
      nested: { apiKey: 'sk-secret', safe: 'visible' },
      attempts: 3,
    })
    captured.restore()

    const [entry] = captured.lines()
    expect(entry).toMatchObject({
      password: '[redacted]',
      enroll_token: '[redacted]',
      passwordHash: '[redacted]',
      patientName: '[redacted]',
      family: '[redacted]',
      given: '[redacted]',
      birthDate: '[redacted]',
      diagnosis: '[redacted]',
      readableId: '[redacted]',
      payload: '[redacted]',
      nested: { apiKey: '[redacted]', safe: 'visible' },
      attempts: 3,
      // A staff account name, not patient data — and the bootstrap line reports it.
      username: 'fatoumata',
    })
    // The whole line must not contain the secrets anywhere.
    const serialized = JSON.stringify(entry)
    for (const secret of [
      'hunter2',
      'tok_live_abc',
      'DIARRA',
      'U99.0',
      'sk-secret',
      'Konaté',
      'CSK-0001',
    ]) {
      expect(serialized).not.toContain(secret)
    }
  })

  it('still has the trace context inside an error handler', async () => {
    // The unhandled-exception line is the one we will actually need in an
    // incident, so it is the one that must not lose its trace id. Hono invokes
    // onError from inside the middleware chain today; a future version moving it
    // outside would silently strip trace_id from exactly that line.
    const captured = captureLogs()
    const app = new Hono()
    app.use('*', traceMiddleware())
    app.onError((err) => {
      log('error', 'unhandled_exception', { error: errorName(err) })
      return new Response('error', { status: 500 })
    })
    app.get('/boom', () => {
      throw new TypeError('relation "patients" does not exist')
    })
    await app.request('/boom')
    captured.restore()

    const [entry] = captured.lines()
    expect(entry.trace_id).toMatch(/^[0-9a-f]{32}$/)
    expect(entry).toMatchObject({ event: 'unhandled_exception', error: 'TypeError', route: '/boom' })
    // The exception message named a table; it must not have reached the line.
    expect(JSON.stringify(entry)).not.toContain('patients')
  })

  it('omits request fields when logging outside a request', () => {
    const captured = captureLogs()
    log('info', 'server_started', { port: 8787 })
    captured.restore()

    const [entry] = captured.lines()
    expect(entry).toMatchObject({ event: 'server_started', port: 8787 })
    expect(entry).not.toHaveProperty('trace_id')
    expect(entry).not.toHaveProperty('route')
  })
})

describe('traceMiddleware — the route, never the request path', () => {
  // A FHIR read names a resource by its id in the path (`/Patient/<id>`), and a log line must name
  // no one. Every line therefore carries the matched PATTERN, whichever handler or
  // middleware answered — and the raw path, the query string or a parameter value never appears.
  const patientId = '6f1c2b8e-3d4a-4e5f-9a0b-1c2d3e4f5a6b'

  async function routeLines(app: Hono, path: string): Promise<Record<string, unknown>[]> {
    const captured = captureLogs()
    await app.request(path)
    captured.restore()
    return captured.lines()
  }

  it('logs the pattern of the handler that answered, not the id it was given', async () => {
    const app = new Hono()
    app.use('*', traceMiddleware())
    const fhir = new Hono()
    fhir.get('/:resourceType/:id', (c) => {
      log('info', 'fhir_read')
      return c.json({ id: c.req.param('id') })
    })
    app.route('/api/v1/fhir/R4', fhir)

    const lines = await routeLines(app, `/api/v1/fhir/R4/Patient/${patientId}?patient=${patientId}`)
    expect(lines.map((l) => l.route)).toEqual([
      '/api/v1/fhir/R4/:resourceType/:id',
      '/api/v1/fhir/R4/:resourceType/:id',
    ])
    expect(lines.map((l) => l.event)).toEqual(['fhir_read', 'request_completed'])
    for (const line of lines) {
      expect(line).not.toHaveProperty('path')
      expect(JSON.stringify(line)).not.toContain(patientId)
    }
  })

  it('logs the pattern of the middleware that refused, when no handler ran', async () => {
    const app = new Hono()
    app.use('*', traceMiddleware())
    const fhir = new Hono()
    fhir.use('*', async (c) => c.text('refused', 403))
    fhir.get('/:resourceType/:id', (c) => c.text('unreachable'))
    app.route('/api/v1/fhir/R4', fhir)

    const [line] = await routeLines(app, `/api/v1/fhir/R4/Patient/${patientId}`)
    expect(line).toMatchObject({ event: 'request_completed', status: 403, route: '/api/v1/fhir/R4/*' })
    expect(JSON.stringify(line)).not.toContain(patientId)
  })

  it('logs the catch-all pattern when no route matched at all', async () => {
    const app = new Hono()
    app.use('*', traceMiddleware())
    app.get('/known', (c) => c.text('ok'))

    const [line] = await routeLines(app, `/unknown/${patientId}`)
    expect(line).toMatchObject({ event: 'request_completed', status: 404, route: '/*' })
    expect(JSON.stringify(line)).not.toContain(patientId)
  })
})

describe('errorName', () => {
  it('yields the exception name and never its message', () => {
    // A message can quote a SQL statement or a patient row; a name cannot.
    const err = new TypeError('relation "patients" does not exist: DIARRA')
    expect(errorName(err)).toBe('TypeError')
  })

  it('handles values that are not Errors', () => {
    expect(errorName('boom')).toBe('string')
    expect(errorName(undefined)).toBe('undefined')
  })

  /**
   * `pg-protocol` overwrites `Error.name` with the wire message type, so every DatabaseError —
   * whatever went wrong — reports as `error`. Without a SQLSTATE beside it, a missing index, a
   * client bug, a deadlock and pool exhaustion are one indistinguishable log line.
   */
  it('cannot tell two database failures apart on its own', () => {
    const uniqueViolation = Object.assign(new Error('duplicate key'), { name: 'error', code: '23505' })
    const statementTimeout = Object.assign(new Error('canceling statement'), {
      name: 'error',
      code: '57014',
    })
    expect(errorName(uniqueViolation)).toBe(errorName(statementTimeout))
    expect(errorCode(uniqueViolation)).toBe('23505')
    expect(errorCode(statementTimeout)).toBe('57014')
  })
})

describe('errorCode', () => {
  it('is absent for anything that is not a SQLSTATE', () => {
    expect(errorCode(new TypeError('boom'))).toBeUndefined()
    expect(errorCode(undefined)).toBeUndefined()
    expect(errorCode('boom')).toBeUndefined()
    // Node system errors use the same `code` property with a different vocabulary.
    expect(errorCode(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBeUndefined()
    expect(errorCode(Object.assign(new Error('x'), { code: 42 }))).toBeUndefined()
  })

  it('never carries free text, whatever the driver attached', () => {
    // `detail` on a uniqueness violation quotes the offending ROW — patient data. Only the
    // five-character standard code is extracted, never the surrounding fields.
    const err = Object.assign(new Error('duplicate key value violates unique constraint'), {
      name: 'error',
      code: '23505',
      detail: 'Key (username)=(diarra.awa) already exists.',
      table: 'facility_users',
    })
    expect(errorCode(err)).toBe('23505')
    expect(JSON.stringify({ error: errorName(err), code: errorCode(err) })).not.toContain('diarra')
  })
})

describe('currentTraceId', () => {
  it('is undefined outside a request', () => {
    expect(currentTraceId()).toBeUndefined()
  })
})
