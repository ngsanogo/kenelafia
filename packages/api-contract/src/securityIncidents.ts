import type { ValidationErrorCode } from './problems.js'

/**
 * Security / personal-data incident register: the event, never whose chart was involved.
 * Procedure: `docs/compliance/data-breach-procedure.md`.
 */

export const INCIDENT_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const
export type IncidentSeverity = (typeof INCIDENT_SEVERITIES)[number]

export const INCIDENT_CATEGORIES = [
  'unauthorized_access',
  'loss_or_theft',
  'misdirected_disclosure',
  'integrity_failure',
  'availability',
  'other',
] as const
export type IncidentCategory = (typeof INCIDENT_CATEGORIES)[number]

/** open → contained → closed. A closed incident is a record: it is not edited or reopened. */
export const INCIDENT_STATUSES = ['open', 'contained', 'closed'] as const
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number]

/** Where the playbook for these incidents lives, so the register can point a responder at it. */
export const INCIDENT_PLAYBOOK_PATH = 'docs/compliance/data-breach-procedure.md'

export const MAX_INCIDENT_SUMMARY_LENGTH = 1000

export interface SecurityIncident {
  incidentId: string
  openedAt: string
  /** Facility user who opened it; null when the opener's account no longer exists. */
  openedBy: string | null
  closedAt: string | null
  severity: IncidentSeverity
  category: IncidentCategory
  summary: string
  status: IncidentStatus
}

export interface SecurityIncidentsResponse {
  incidents: SecurityIncident[]
  /** Repository path of the procedure to follow. */
  playbook: string
  serverTime: string
}

export interface OpenSecurityIncidentRequest {
  severity: IncidentSeverity
  category: IncidentCategory
  summary: string
}

export interface UpdateSecurityIncidentRequest {
  severity?: IncidentSeverity
  summary?: string
  status?: IncidentStatus
}

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === 'string' && (list as readonly string[]).includes(v)

type Validated<T> = { ok: true; value: T } | { ok: false; field: string; code: ValidationErrorCode }

function validSummary(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= MAX_INCIDENT_SUMMARY_LENGTH
}

export function validateOpenIncident(raw: unknown): Validated<OpenSecurityIncidentRequest> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, field: 'body', code: 'validation.invalid_type' }
  }
  const o = raw as Record<string, unknown>
  if (!isOneOf(INCIDENT_SEVERITIES, o.severity)) {
    return { ok: false, field: 'severity', code: 'validation.unknown_value' }
  }
  if (!isOneOf(INCIDENT_CATEGORIES, o.category)) {
    return { ok: false, field: 'category', code: 'validation.unknown_value' }
  }
  if (!validSummary(o.summary)) return { ok: false, field: 'summary', code: 'validation.invalid_type' }
  return {
    ok: true,
    value: { severity: o.severity, category: o.category, summary: o.summary.trim() },
  }
}

export function validateUpdateIncident(raw: unknown): Validated<UpdateSecurityIncidentRequest> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, field: 'body', code: 'validation.invalid_type' }
  }
  const o = raw as Record<string, unknown>
  const value: UpdateSecurityIncidentRequest = {}
  for (const [key, v] of Object.entries(o)) {
    if (key === 'severity') {
      if (!isOneOf(INCIDENT_SEVERITIES, v)) {
        return { ok: false, field: key, code: 'validation.unknown_value' }
      }
      value.severity = v
    } else if (key === 'status') {
      if (!isOneOf(INCIDENT_STATUSES, v)) {
        return { ok: false, field: key, code: 'validation.unknown_value' }
      }
      value.status = v
    } else if (key === 'summary') {
      if (!validSummary(v)) return { ok: false, field: key, code: 'validation.invalid_type' }
      value.summary = v.trim()
    } else {
      return { ok: false, field: key, code: 'validation.unknown_value' }
    }
  }
  if (Object.keys(value).length === 0) {
    return { ok: false, field: 'body', code: 'validation.required' }
  }
  return { ok: true, value }
}
