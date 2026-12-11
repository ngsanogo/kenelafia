import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import {
  NAMESPACE_ROOT,
  PROBLEM_CONTENT_TYPE,
  PROBLEMS,
  problemType,
  type ProblemCode,
  type ProblemDetails,
} from '@kenelafia/api-contract'
import { traceMiddleware } from './observability.js'
import { problem, validationProblem } from './problem.js'

const ALL_CODES = Object.keys(PROBLEMS) as ProblemCode[]

/** Serves one problem through the real middleware chain, as a route would. */
async function serve(build: (c: never) => Response): Promise<{ res: Response; body: ProblemDetails }> {
  const app = new Hono()
  app.use('*', traceMiddleware())
  app.get('/x', build as never)
  const res = await app.request('/x')
  return { res, body: (await res.json()) as ProblemDetails }
}

describe('problem responses (RFC 9457)', () => {
  it('answers with application/problem+json, not bare JSON', async () => {
    const { res } = await serve((c) => problem(c, 'auth.invalid_credentials'))
    expect(res.headers.get('Content-Type')).toContain(PROBLEM_CONTENT_TYPE)
  })

  it('carries type, title, status and code', async () => {
    const { res, body } = await serve((c) => problem(c, 'auth.invalid_credentials'))
    expect(res.status).toBe(401)
    expect(body).toMatchObject({
      type: `${NAMESPACE_ROOT}/problems/auth-invalid-credentials`,
      title: 'Authentication failed',
      status: 401,
      code: 'auth.invalid_credentials',
    })
  })

  it('attaches the trace id, so a reported error is findable in the logs', async () => {
    const { body } = await serve((c) => problem(c, 'site.not_found'))
    expect(body.trace_id).toMatch(/^[0-9a-f]{32}$/)
  })

  it('lists rejected fields on a validation failure', async () => {
    const { res, body } = await serve((c) =>
      validationProblem(c, [
        { field: 'username', code: 'validation.required' },
        { field: 'deviceId', code: 'validation.invalid_uuid_v4' },
      ]),
    )
    expect(res.status).toBe(400)
    expect(body.code).toBe('validation.failed')
    expect(body.errors).toEqual([
      { field: 'username', code: 'validation.required' },
      { field: 'deviceId', code: 'validation.invalid_uuid_v4' },
    ])
  })

  it('omits errors entirely when there are none', async () => {
    const { body } = await serve((c) => problem(c, 'site.suspended'))
    expect(body).not.toHaveProperty('errors')
  })
})

describe('problem catalog', () => {
  it('covers every code with a 4xx or 5xx status', () => {
    // A problem that answers 200 would be a bug the type system cannot see.
    expect(ALL_CODES.length).toBeGreaterThan(20)
    for (const code of ALL_CODES) {
      expect(PROBLEMS[code].status, code).toBeGreaterThanOrEqual(400)
      expect(PROBLEMS[code].status, code).toBeLessThan(600)
    }
  })

  it('derives each type URI from its code, so the two cannot disagree', () => {
    for (const code of ALL_CODES) {
      expect(problemType(code)).toBe(`${NAMESPACE_ROOT}/problems/${code.replace(/[._]/g, '-')}`)
    }
    expect(new Set(ALL_CODES.map(problemType)).size).toBe(ALL_CODES.length)
  })

  it('names every code domain.error, never bare', () => {
    // The convention is the contract: a client can group by domain.
    for (const code of ALL_CODES) expect(code).toMatch(/^[a-z]+\.[a-z_]+$/)
  })

  it('gives a title that describes the class, never the occurrence', () => {
    // RFC 9457 §3.1.4: the title must not vary between occurrences — and it is
    // English developer text, never shown to a user. Anything user-facing lives
    // in the client's i18n bundle. Guard: no title may interpolate.
    for (const code of ALL_CODES) {
      expect(PROBLEMS[code].title, code).not.toMatch(/[{$]/)
    }
  })

  it('says nothing about the internals when an exception escapes', async () => {
    // The one problem an unknown fault becomes. If this ever grew a detail, an
    // exception message — SQL, a table name, a patient row — would reach clients.
    const { res, body } = await serve((c) => problem(c, 'internal.unexpected_error'))
    expect(res.status).toBe(500)
    expect(JSON.stringify(body)).not.toMatch(/sql|relation|postgres|\/src\/|Error:/i)
    expect(Object.keys(body).sort()).toEqual(['code', 'status', 'title', 'trace_id', 'type'])
  })
})
