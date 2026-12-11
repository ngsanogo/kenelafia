import type { Context } from 'hono'
import { currentTraceId } from '../runtime/observability.js'

const FHIR_JSON = 'application/fhir+json'

/** The R4 `IssueType` codes this API answers with. */
type FhirIssueCode = 'invalid' | 'required' | 'not-found' | 'not-supported'

/**
 * FHIR refusal as `OperationOutcome` (not the RFC 9457 problem document used elsewhere).
 * Auth, permission and rate-limit refusals stay on the shared problem document.
 * `diagnostics` must be a fixed caller sentence — never echo a request id — plus the trace id
 * (logs carry the route pattern, never the path: `observability.ts`).
 */
export function operationOutcome(
  c: Context,
  status: 400 | 404 | 415,
  code: FhirIssueCode,
  diagnostics: string,
): Response {
  const traceId = currentTraceId()
  const body = {
    resourceType: 'OperationOutcome',
    issue: [
      {
        severity: 'error',
        code,
        diagnostics: traceId ? `${diagnostics} (trace ${traceId})` : diagnostics,
      },
    ],
  }
  c.header('Content-Type', FHIR_JSON)
  return c.body(JSON.stringify(body), status)
}

export function fhirJson(c: Context, resource: unknown): Response {
  c.header('Content-Type', FHIR_JSON)
  return c.body(JSON.stringify(resource), 200)
}
