import { gzipSync } from 'node:zlib'
import { Hono } from 'hono'
import type { Context, Next } from 'hono'
import type pg from 'pg'
import {
  moduleContextFromConfig,
  resolveModuleFlags,
  type PermissionOverrides,
} from '@kenelafia/api-contract'
import { authMiddleware, getAuth, requirePermission } from '../auth/auth.js'
import { dataFeedRateLimiter } from '../runtime/rateLimit.js'
import { problem } from '../runtime/problem.js'
import { requirePersonSession } from '../auth/personSession.js'
import { getPersonSession } from '../auth/personSessionScope.js'
import { accessAuditSessionId } from '../audit/accessAuditDigest.js'
import { mayReadSensitiveClinical } from '../sync/sensitiveAccess.js'
import { buildCapabilityStatement } from './capability.js'
import { fhirJson, operationOutcome } from './outcome.js'
import {
  bulkExportFhirAudited,
  decodeExportCursor,
  encodeExportCursor,
  FHIR_BULK_EXPORT_MAX_RESOURCES,
  readFhirResourceAudited,
  searchFhirByPatientAudited,
  type FhirReadAuth,
} from './service.js'
import {
  FHIR_PATIENT_SEARCH_PARAMS,
  FHIR_READ_RESOURCE_TYPES,
  FHIR_RESOURCE_MODULE,
  isFhirReadResourceType,
  type FhirReadResourceType,
} from './types.js'

async function entitledFhirTypes(pool: pg.Pool, siteId: string): Promise<Set<FhirReadResourceType>> {
  const { rows } = await pool.query<{ config: unknown }>('SELECT config FROM sites WHERE id = $1', [
    siteId,
  ])
  const flags = resolveModuleFlags(moduleContextFromConfig(rows[0]?.config))
  return new Set(FHIR_READ_RESOURCE_TYPES.filter((type) => flags[FHIR_RESOURCE_MODULE[type]]))
}

const NOT_SERVED = 'This resource type is not served here'

/** The path's resource type when this facility serves it: a known type, of a module it bought. */
async function servedType(c: Context, pool: pg.Pool): Promise<FhirReadResourceType | null> {
  const type = c.req.param('resourceType') ?? ''
  if (!isFhirReadResourceType(type)) return null
  return (await entitledFhirTypes(pool, getAuth(c).siteId)).has(type) ? type : null
}

/**
 * `/api/v1/fhir/R4` — read-only FHIR R4. No patient id in a URL except as the resource read's id.
 * Search/export name the patient in a POST body (`[type]/_search` form-encoded, FHIR R4 §3.1.0.8.1;
 * `Patient/$export` Parameters). GET refuses `patient`/`subject`/`_id`. Read paths are never logged
 * (route pattern only); every disclosure is journalled against the patient.
 */

/** FHIR R4 `id` grammar. */
const FHIR_ID = /^[A-Za-z0-9\-.]{1,64}$/
/** A patient reference as a search or export names it: `Patient/<id>` or a bare `<id>`. */
const PATIENT_REFERENCE = /^(?:Patient\/)?([A-Za-z0-9\-.]{1,64})$/
/** Query parameters that can carry a patient id — refused in every FHIR URL. */
const PATIENT_URL_PARAMS = ['patient', 'subject', '_id']
const FORM = 'application/x-www-form-urlencoded'

const POST_SEARCH_HINT =
  'A search names its patient in a form-encoded POST to [type]/_search; no patient id travels in a URL'
const POST_EXPORT_HINT =
  'A patient export names its patients in a Parameters resource POSTed to Patient/$export; no patient id travels in a URL'

function queryOf(c: Context): URLSearchParams {
  return new URL(c.req.url).searchParams
}

function urlNamesPatient(c: Context): boolean {
  const query = queryOf(c)
  return PATIENT_URL_PARAMS.some((name) => query.has(name))
}

function mediaType(c: Context): string {
  return (c.req.header('Content-Type') ?? '').split(';')[0].trim().toLowerCase()
}

function readAuth(c: Context): FhirReadAuth {
  const auth = getAuth(c)
  const person = getPersonSession(c)
  const overrides = c.get('userOverrides') as PermissionOverrides | undefined
  return {
    siteId: auth.siteId,
    deviceId: auth.deviceId,
    userId: person.sub,
    sessionId: accessAuditSessionId(person.sub, person.authTime),
    mayReadSensitive: mayReadSensitiveClinical(auth.role, overrides),
  }
}

function patientIdOf(reference: string): string | undefined {
  return PATIENT_REFERENCE.exec(reference.trim())?.[1]
}

/** `_type` → resource types, or null when any value is not served here. */
function parseTypes(values: readonly string[]): FhirReadResourceType[] | null {
  const types = values
    .flatMap((v) => v.split(','))
    .map((t) => t.trim())
    .filter(Boolean)
  return types.every(isFhirReadResourceType) ? types : null
}

async function search(
  c: Context,
  pool: pg.Pool,
  resourceType: FhirReadResourceType,
  params: URLSearchParams,
): Promise<Response> {
  const patientParams = FHIR_PATIENT_SEARCH_PARAMS[resourceType]
  const supported = new Set([...patientParams, '_count', '_format'])
  for (const name of params.keys()) {
    // Ignoring an unsupported filter would return rows the client believes it excluded.
    if (!supported.has(name)) {
      return operationOutcome(
        c,
        400,
        'not-supported',
        `Unsupported search parameter for ${resourceType}; supported: ${[...supported].join(', ')}`,
      )
    }
  }
  const named = patientParams.flatMap((name) => params.getAll(name))
  if (named.length === 0) {
    return operationOutcome(
      c,
      400,
      'required',
      `A ${resourceType} search names one patient (${patientParams.join(' or ')})`,
    )
  }
  const ids = new Set(named.map(patientIdOf))
  const [patientId] = ids
  if (ids.size !== 1 || patientId === undefined) {
    return operationOutcome(c, 400, 'invalid', 'A search names exactly one Patient reference')
  }
  const formats = params.getAll('_format')
  if (formats.some((f) => !['json', 'application/fhir+json', 'application/json'].includes(f))) {
    return operationOutcome(c, 400, 'not-supported', 'This server answers JSON only')
  }
  const counts = params.getAll('_count')
  if (counts.length > 1 || counts.some((v) => !/^\d{1,6}$/.test(v))) {
    return operationOutcome(c, 400, 'invalid', '_count is one non-negative integer')
  }
  const result = await searchFhirByPatientAudited(
    pool,
    readAuth(c),
    resourceType,
    patientId,
    counts.length ? Number(counts[0]) : undefined,
  )
  if (result.status === 'patient-not-found') {
    return operationOutcome(c, 404, 'not-found', 'No live Patient record has that id here')
  }
  return fhirJson(c, {
    resourceType: 'Bundle',
    type: 'searchset',
    total: result.total,
    entry: result.resources.map((resource) => ({
      fullUrl: `${resource.resourceType}/${resource.id}`,
      resource,
      search: { mode: 'match' },
    })),
  })
}

interface ExportRequest {
  types?: FhirReadResourceType[]
  patientIds?: string[]
  /** `_cursor` as received; undefined on a first page. */
  cursor?: string
}

const CURSOR_REFUSED =
  'The _cursor is not one this export returned in X-FHIR-Export-Next-Cursor, with the same _type'
/** A cursor names the last record of its page, which can be a Patient: it stays out of URLs too. */
const POST_CURSOR_HINT =
  'The next page of an export is asked for with _cursor in a Parameters resource POSTed to $export; no record id travels in a URL'

async function runExport(c: Context, pool: pg.Pool, request: ExportRequest): Promise<Response> {
  const after = request.cursor === undefined ? undefined : decodeExportCursor(request.cursor)
  if (after === null) return operationOutcome(c, 400, 'invalid', CURSOR_REFUSED)
  const entitled = await entitledFhirTypes(pool, getAuth(c).siteId)
  const asked = request.types?.length ? request.types : [...entitled]
  if (asked.some((type) => !entitled.has(type))) {
    return operationOutcome(c, 400, 'not-supported', 'A _type is not served here')
  }
  const result = await bulkExportFhirAudited(pool, readAuth(c), { ...request, types: asked, after })
  if (result.status === 'patient-not-found') {
    return operationOutcome(c, 404, 'not-found', 'A named patient is not a live Patient record here')
  }
  if (result.status === 'cursor-invalid') return operationOutcome(c, 400, 'invalid', CURSOR_REFUSED)
  const ndjson = result.resources.map((r) => JSON.stringify(r)).join('\n')
  const gzip = (c.req.header('Accept-Encoding') ?? '').includes('gzip')
  const body = gzip ? gzipSync(Buffer.from(ndjson, 'utf8')) : Buffer.from(ndjson, 'utf8')
  c.header('Content-Type', 'application/fhir+ndjson')
  if (gzip) c.header('Content-Encoding', 'gzip')
  // `Truncated` keeps its meaning for a client that does not page: this file is not the whole export.
  c.header('X-FHIR-Export-Truncated', result.next ? 'true' : 'false')
  c.header('X-FHIR-Export-Limit', String(FHIR_BULK_EXPORT_MAX_RESOURCES))
  if (result.next) c.header('X-FHIR-Export-Next-Cursor', encodeExportCursor(result.next))
  return c.body(body)
}

/** `GET $export` — whole site, first page only; a patient export and a next page are the POST form. */
async function exportByGet(c: Context, pool: pg.Pool): Promise<Response> {
  const query = queryOf(c)
  if (urlNamesPatient(c)) return operationOutcome(c, 400, 'invalid', POST_EXPORT_HINT)
  if (query.has('_cursor')) return operationOutcome(c, 400, 'invalid', POST_CURSOR_HINT)
  for (const name of query.keys()) {
    if (name !== '_type') {
      return operationOutcome(c, 400, 'not-supported', 'Supported export parameter: _type')
    }
  }
  const types = parseTypes(query.getAll('_type'))
  if (!types) return operationOutcome(c, 400, 'not-supported', 'A _type is not served here')
  return runExport(c, pool, { types })
}

/** Bulk Data POST kick-off: `_type` (valueString); on `Patient/$export`, also `patient` refs. */
async function exportByPost(c: Context, pool: pg.Pool, patientLevel: boolean): Promise<Response> {
  if (urlNamesPatient(c)) return operationOutcome(c, 400, 'invalid', POST_EXPORT_HINT)
  if ([...queryOf(c).keys()].length > 0) {
    return operationOutcome(c, 400, 'invalid', 'A POST export takes its parameters in the body')
  }
  if (!['application/fhir+json', 'application/json'].includes(mediaType(c))) {
    return operationOutcome(c, 415, 'not-supported', 'A POST export body is a FHIR Parameters resource')
  }
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return operationOutcome(c, 400, 'invalid', 'The body is not JSON')
  }
  const parameters = (body as { resourceType?: unknown; parameter?: unknown } | null) ?? {}
  if (parameters.resourceType !== 'Parameters') {
    return operationOutcome(c, 400, 'invalid', 'The body is a FHIR Parameters resource')
  }
  const list: unknown[] = Array.isArray(parameters.parameter) ? parameters.parameter : []
  const typeValues: string[] = []
  const patientIds: string[] = []
  const cursors: string[] = []
  for (const raw of list) {
    const p = (raw ?? {}) as { name?: unknown; valueString?: unknown; valueReference?: unknown }
    if (p.name === '_type' && typeof p.valueString === 'string') {
      typeValues.push(p.valueString)
      continue
    }
    if (p.name === '_cursor' && typeof p.valueString === 'string') {
      cursors.push(p.valueString)
      continue
    }
    if (p.name === 'patient' && patientLevel) {
      const reference = (p.valueReference as { reference?: unknown } | undefined)?.reference
      const id = typeof reference === 'string' ? patientIdOf(reference) : undefined
      if (id === undefined) {
        return operationOutcome(c, 400, 'invalid', 'patient is a valueReference to a Patient')
      }
      patientIds.push(id)
      continue
    }
    return operationOutcome(
      c,
      400,
      'not-supported',
      patientLevel
        ? 'Supported export parameters: _type, _cursor (valueString), patient (valueReference)'
        : 'Supported export parameters: _type, _cursor (valueString); a patient export is Patient/$export',
    )
  }
  const types = parseTypes(typeValues)
  if (!types) return operationOutcome(c, 400, 'not-supported', 'A _type is not served here')
  if (cursors.length > 1) return operationOutcome(c, 400, 'invalid', CURSOR_REFUSED)
  return runExport(c, pool, { types, patientIds, cursor: cursors[0] })
}

export function createFhirRoutes(pool: pg.Pool): Hono {
  const fhir = new Hono()
  fhir.use('*', authMiddleware(pool))
  fhir.use('*', async (c: Context, next: Next) => {
    const limited = dataFeedRateLimiter.take(`fhir:${getAuth(c).deviceId}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    return next()
  })
  fhir.use('*', async (c: Context, next: Next) => {
    const denied = await requirePermission(c, 'fhir:read')
    if (denied) return denied
    if (!getAuth(c).userId) return problem(c, 'auth.role_required')
    const person = await requirePersonSession(c)
    if (person instanceof Response) return person
    c.set('personSession', person)
    return next()
  })

  fhir.get('/metadata', async (c) => {
    const u = new URL(c.req.url)
    u.pathname = '/api/v1/fhir/R4'
    u.search = ''
    const entitled = await entitledFhirTypes(pool, getAuth(c).siteId)
    return fhirJson(c, buildCapabilityStatement(u.toString(), [...entitled]))
  })

  fhir.get('/$export', (c) => exportByGet(c, pool))
  fhir.get('/Patient/$export', (c) => exportByGet(c, pool))
  fhir.post('/$export', (c) => exportByPost(c, pool, false))
  fhir.post('/Patient/$export', (c) => exportByPost(c, pool, true))

  fhir.post('/:resourceType/_search', async (c) => {
    const resourceType = await servedType(c, pool)
    if (!resourceType) return operationOutcome(c, 404, 'not-supported', NOT_SERVED)
    if (urlNamesPatient(c)) return operationOutcome(c, 400, 'invalid', POST_SEARCH_HINT)
    if (mediaType(c) !== FORM) {
      return operationOutcome(c, 415, 'not-supported', `A POST search body is ${FORM}`)
    }
    const params = new URLSearchParams([
      ...queryOf(c).entries(),
      ...new URLSearchParams(await c.req.text()).entries(),
    ])
    return search(c, pool, resourceType, params)
  })

  fhir.get('/:resourceType/:id', async (c) => {
    const resourceType = await servedType(c, pool)
    if (!resourceType) return operationOutcome(c, 404, 'not-supported', NOT_SERVED)
    const id = c.req.param('id')
    if (!FHIR_ID.test(id)) return operationOutcome(c, 400, 'invalid', 'Not a FHIR resource id')
    const resource = await readFhirResourceAudited(pool, readAuth(c), resourceType, id)
    return resource
      ? fhirJson(c, resource)
      : operationOutcome(c, 404, 'not-found', `No live ${resourceType} has that id here`)
  })

  fhir.get('/:resourceType', async (c) => {
    const resourceType = await servedType(c, pool)
    if (!resourceType) return operationOutcome(c, 404, 'not-supported', NOT_SERVED)
    // All searches name a patient; GET would put that id in the URL.
    return urlNamesPatient(c)
      ? operationOutcome(c, 400, 'invalid', POST_SEARCH_HINT)
      : operationOutcome(c, 400, 'required', POST_SEARCH_HINT)
  })
  return fhir
}
