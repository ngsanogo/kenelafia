import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import type { Context, MiddlewareHandler } from 'hono'
import { routePath } from 'hono/route'

const SERVICE_NAME = 'sync-api'

/** Ambient facts about the request being served, carried without threading a
 *  parameter through every function. */
interface RequestContext {
  traceId: string
  method: string
  /**
   * The route PATTERN that is handling the request (`/api/v1/fhir/R4/:resourceType/:id`), read
   * when a line is written — never the request path, which can carry a patient id
   * (`/fhir/R4/Patient/<id>`). See {@link traceMiddleware}.
   */
  route: () => string
  /** Filled in by the auth middleware once the caller is known. */
  userId?: string
}

/**
 * AsyncLocalStorage keeps the context attached to the logical request across
 * every `await` in its call tree — no globals, no parameter threading, and no
 * leakage between concurrent requests. This is the Node standard library, not a
 * framework: nothing to install, nothing to keep in sync.
 */
const requestStore = new AsyncLocalStorage<RequestContext>()

function currentContext(): RequestContext | undefined {
  return requestStore.getStore()
}

export function currentTraceId(): string | undefined {
  return requestStore.getStore()?.traceId
}

/** W3C Trace Context: `00-<32 hex trace-id>-<16 hex parent-id>-<2 hex flags>`. */
const TRACEPARENT_PATTERN = /^[0-9a-f]{2}-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/
const INVALID_TRACE_ID = '0'.repeat(32)

/**
 * Continue the caller's trace when it sends a valid W3C `traceparent`, else
 * start a new one. Following the W3C format (rather than inventing a header) is
 * what makes this OpenTelemetry-compatible later without touching call sites:
 * an OTel SDK dropped in front would recognise these ids as its own.
 *
 * An all-zero trace-id is explicitly invalid per the spec and must be replaced,
 * not propagated.
 */
export function resolveTraceId(traceparent: string | undefined): string {
  const match = traceparent ? TRACEPARENT_PATTERN.exec(traceparent.trim()) : null
  const inbound = match?.[1]
  if (inbound && inbound !== INVALID_TRACE_ID) return inbound
  return randomBytes(16).toString('hex')
}

export type Severity = 'debug' | 'info' | 'warn' | 'error'

/**
 * Field names whose VALUE must never reach a log line, whatever the caller
 * intended. Matching is on the key, case-insensitive, by substring — so
 * `passwordHash`, `enroll_token`, `apiKey` and `patientName` are all caught
 * without an exhaustive list. Deny by default beats remembering to redact at
 * each call site.
 *
 * Deliberately NOT matched: bare `name` and `auth`, which would redact
 * `hostname` and `author` and leave us with unreadable logs; and `username`,
 * which names a staff account, not a patient, and which the bootstrap line
 * exists to report.
 */
const REDACTED_KEY_PATTERN =
  /password|passwd|token|secret|key|authorization|cookie|credential|hash|payload|patient|email|phone|family|given|birth|diagnos|readable|address|national.?id|nin/i

const REDACTED = '[redacted]'

function redactValue(key: string, value: unknown): unknown {
  if (REDACTED_KEY_PATTERN.test(key)) return REDACTED
  if (value === null || value === undefined) return value
  if (Array.isArray(value)) return value.map((item, index) => redactValue(String(index), item))
  if (typeof value === 'object') return redactFields(value as Record<string, unknown>)
  return value
}

function redactFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, redactValue(k, v)]))
}

/**
 * One JSON object per line on stdout — the shape every log shipper reads, and
 * the reason we do not need one. Docker already captures stdout.
 *
 * `error` carries the exception NAME only. A message can quote a SQL statement
 * or a row value; a name cannot. The stack stays out of the logs entirely.
 */
export function log(severity: Severity, event: string, fields: Record<string, unknown> = {}): void {
  const context = currentContext()
  const entry = {
    timestamp: new Date().toISOString(),
    severity,
    service: SERVICE_NAME,
    event,
    trace_id: context?.traceId,
    method: context?.method,
    route: context?.route(),
    user_id: context?.userId,
    ...redactFields(fields),
  }
  // Drop keys that are absent outside a request, so lines stay readable.
  const compact = Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined))
  process.stdout.write(`${JSON.stringify(compact)}\n`)
}

/** Name of an exception, never its message — see `log`. */
export function errorName(err: unknown): string {
  return err instanceof Error ? err.name : typeof err
}

/**
 * PostgreSQL SQLSTATE of an exception, when there is one.
 *
 * `errorName` alone is useless for database failures: `pg-protocol` overwrites `Error.name` with
 * the wire message type, so EVERY `DatabaseError` logs as `{"error":"error"}`. A unique violation
 * (23505, a client bug), a statement timeout (57014, a missing index), a deadlock (40P01), pool
 * exhaustion (53300) and an RLS denial (42501) were indistinguishable in production — and the
 * careful `statement_timeout` tuning in `db.ts` was unobservable, because nothing said when it
 * fired.
 *
 * SQLSTATE is a fixed five-character vocabulary defined by the standard. It carries no patient
 * data, unlike `err.message` and especially `err.detail`, which quotes the offending row on a
 * uniqueness violation — those must never be logged (see `log`).
 */
export function errorCode(err: unknown): string | undefined {
  const code: unknown = (err as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined
}

/** Attach the caller's identity to the current trace, once auth has resolved it. */
export function setContextUser(userId: string): void {
  const context = currentContext()
  if (context) context.userId = userId
}

/**
 * The highest route index Hono has dispatched for this request. Hono sets `routeIndex` as it
 * enters each handler and, since v5, puts it back when that handler's `next()` returns: read
 * after `next()`, it names the middleware that asked, not the handler that answered. The
 * property keeps its meaning for Hono's own reads (`c.req.param()`); only the highest value is
 * kept on the side.
 */
function deepestRouteIndex(c: Context): () => number {
  let current = c.req.routeIndex
  let deepest = current
  Object.defineProperty(c.req, 'routeIndex', {
    configurable: true,
    enumerable: true,
    get: () => current,
    set: (index: number) => {
      current = index
      deepest = Math.max(deepest, index)
    },
  })
  return () => deepest
}

/**
 * Opens a trace for every incoming request, and closes it with one access line.
 *
 * Must be registered before any middleware that logs or fails, otherwise those
 * lines have no trace_id.
 *
 * The access line is what makes the trace id worth having: without it the only
 * traced events are failures, and "what was this user doing when it broke" has
 * no answer. Method and matched route only — never the request path, the query
 * string or the body, which can all carry patient identifiers: the FHIR read
 * names a resource by its id in the path (`/fhir/R4/Patient/<id>`), and a log
 * line must name no one.
 *
 * The route is the pattern Hono matched for the deepest handler the request has
 * reached when the line is written (`hono/route` `routePath`): the handler that
 * answered, or the middleware that refused first (an auth refusal logs
 * `/api/v1/fhir/R4/*`), or `/*` when nothing under the app's routes matched. A
 * pattern names an endpoint, never a parameter value.
 */
export function traceMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const deepest = deepestRouteIndex(c)
    const context: RequestContext = {
      traceId: resolveTraceId(c.req.header('traceparent')),
      method: c.req.method,
      route: () => routePath(c, deepest()),
    }
    await requestStore.run(context, async () => {
      const startedAt = Date.now()
      try {
        await next()
      } finally {
        log(c.res.status >= 500 ? 'error' : 'info', 'request_completed', {
          status: c.res.status,
          duration_ms: Date.now() - startedAt,
        })
      }
    })
  }
}
