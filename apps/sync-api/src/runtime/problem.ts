import type { Context } from 'hono'
import {
  PROBLEM_CONTENT_TYPE,
  PROBLEMS,
  problemDetails,
  type FieldError,
  type ProblemCode,
  type ReviewReason,
} from '@kenelafia/api-contract'
import { noteAuthSignal } from '../auth/authSignals.js'
import { currentTraceId } from './observability.js'

/**
 * The one way this API reports a failure.
 *
 * Every error response goes through here, which is what makes the guarantees
 * hold repo-wide rather than per call site:
 *  - the HTTP status comes from the catalog, so a code cannot mean 403 in one
 *    route and 404 in another;
 *  - the body is `application/problem+json` (RFC 9457), never bare JSON;
 *  - the trace id is attached automatically, so any error a user reports can be
 *    found in the logs without asking them anything;
 *  - nothing but the code, the title and the field paths can ever get out — no
 *    exception message, no SQL, no path.
 *
 * @example return problem(c, 'auth.invalid_credentials')
 */
export function problem(
  c: Context,
  code: ProblemCode,
  options: {
    errors?: readonly FieldError[]
    reason?: ReviewReason
    mfaTicket?: string
    otpauthUrl?: string
    totpSecret?: string
    webauthnAvailable?: boolean
  } = {},
): Response {
  // Low-cardinality auth refusal counter for operator scrapers (no PHI in the label).
  if (code.startsWith('auth.')) noteAuthSignal(code)
  const body = problemDetails(code, { traceId: currentTraceId(), ...options })
  c.header('Content-Type', PROBLEM_CONTENT_TYPE)
  // The status lives in the catalog, next to the code that implies it.
  return c.body(JSON.stringify(body), PROBLEMS[code].status as 400)
}

/** A rejected request body. The field paths come straight from the validators. */
export function validationProblem(c: Context, errors: readonly FieldError[]): Response {
  return problem(c, 'validation.failed', { errors })
}
