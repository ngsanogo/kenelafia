/**
 * Which authenticated routes a device bearer ALONE may reach — the person-session scope.
 *
 * Why a middleware and an allow-list, not a `requirePersonSession(c)` line in each handler: gating
 * route by route leaves any read reachable on the 14-day device bearer alone, with no recent proof
 * that a person was at the keyboard, unless someone remembers to add the check. Here the rule is the
 * default: every route of the `/sync` and `/facility` authenticated groups requires a live person
 * session, and a route escapes it only by being written below WITH its reason. A new route is gated
 * the day it is added, and `personSessionScope.test.ts` walks the app's real route table so an
 * exemption that no longer names a route fails the build instead of lingering.
 */
import type { Context, MiddlewareHandler, Next } from 'hono'
import { requirePersonSession, type PersonSessionClaims } from './personSession.js'

export interface DeviceBearerOnlyRoute {
  method: 'GET' | 'POST'
  /** Full request path, as `c.req.path` reports it. None of these carries a parameter. */
  path: string
  reason: string
}

export const DEVICE_BEARER_ONLY_ROUTES: readonly DeviceBearerOnlyRoute[] = [
  {
    method: 'POST',
    path: '/api/v1/facility/session',
    reason: 'mints the person session from the password — it cannot require the thing it creates',
  },
  {
    method: 'GET',
    path: '/api/v1/sync/status',
    reason:
      "this device's last sync and the instance identity; the site-wide counters ride along only " +
      'for `admin:sync` WITH a verified person session, per kind that role may read — no entity, ' +
      'no payload',
  },
  {
    method: 'GET',
    path: '/api/v1/sync/summary',
    reason: 'per-kind watermarks (max HLC) and the purge head, filtered by role; no entity or payload',
  },
  {
    method: 'POST',
    path: '/api/v1/sync/telemetry',
    reason:
      'closed-vocabulary technical counters; a broken or role-less workstation is exactly the one ' +
      'that must still report (see the route comment)',
  },
  {
    method: 'GET',
    path: '/api/v1/sync/telemetry',
    reason: 'aggregated technical counters for `admin:sync`; no patient data',
  },
  {
    method: 'GET',
    path: '/api/v1/sync/purges',
    reason:
      'the order to DESTROY local PHI (ids and kinds only) must reach a workstation whatever its ' +
      'session state, or an erased record survives on it',
  },
]

function isExempt(method: string, path: string): boolean {
  return DEVICE_BEARER_ONLY_ROUTES.some((route) => route.method === method && route.path === path)
}

/**
 * Installed on an authenticated group AFTER `authMiddleware` (it reads the live device binding) and
 * BEFORE the group's routes, so the refusal happens before any permission check or body parsing.
 * The verified claims are kept on the context for the handlers that need the person's id.
 */
export function personSessionScope(): MiddlewareHandler {
  return async (c: Context, next: Next) => {
    if (isExempt(c.req.method, c.req.path)) return next()
    const person = await requirePersonSession(c)
    if (person instanceof Response) return person
    c.set('personSession', person)
    return next()
  }
}

/**
 * On a device-bearer-only route, the person session the request carries — verified exactly like
 * {@link requirePersonSession} — or null when it carries none or an invalid one. For a route that
 * serves less to a bare device bearer than to a person who proved presence (`/sync/status`), never
 * for a route that must refuse without one.
 */
export async function optionalPersonSession(c: Context): Promise<PersonSessionClaims | null> {
  const verified = await requirePersonSession(c)
  return verified instanceof Response ? null : verified
}

/**
 * The claims {@link personSessionScope} verified for this request. Throws when absent: a handler
 * that asks for them on an exempt route is a programming error, and failing loudly beats acting
 * for an unverified person.
 */
export function getPersonSession(c: Context): PersonSessionClaims {
  const claims = c.get('personSession') as PersonSessionClaims | undefined
  if (!claims) {
    throw new Error(`No verified person session on ${c.req.method} ${c.req.path}.`)
  }
  return claims
}
