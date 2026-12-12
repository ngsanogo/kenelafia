import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { gunzipSync } from 'node:zlib'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { createApp } from '../app.js'
import { encryptPayload, singleKeyring } from '../crypto/payloadCrypto.js'
import { withTenant } from '../db/db.js'
import { partitionAndStorePatientIdentity } from '../crypto/identityVault.js'
import { requireIdentityKeyring } from '../config.js'
import { enrollRateLimiter } from '../runtime/rateLimit.js'
import {
  bindDeviceToRole,
  openTestPool,
  seedSignedInSite,
  syncAuthHeaders,
} from '../sync/testHelpers.js'
import { CODE_SYSTEM, EXTERNAL_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import {
  bulkExportFhirAudited,
  encodeExportCursor,
  type FhirExportCursor,
  type FhirReadAuth,
} from './service.js'
import type { FhirReadResourceType } from './types.js'

/**
 * FHIR R4 read API over HTTP and the real database: permission, compartment via `subject_id`,
 * no patient id in URLs, and one journal row per patient disclosed.
 */

const KEYRING = singleKeyring('test-payload-secret-min32-characters!!')
const UPDATED_AT = '2026-09-01T10:00:00.000Z'
const BASE = '/api/v1/fhir/R4'

interface JournalRow {
  id: string
  action: string
  target_type: string
  target_id: string | null
  user_id: string
  session_id: string | null
  request_id: string | null
}

interface OperationOutcome {
  resourceType: string
  issue: { severity: string; code: string; diagnostics: string }[]
}

interface Bundle {
  resourceType: string
  type: string
  total: number
  entry: { resource: { resourceType: string; id: string; [key: string]: unknown } }[]
}

type ExportLine = { resourceType: string; id: string; [key: string]: unknown }

type Reply = Response | Promise<Response>

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

// Enrolment budget is process-wide module state; reset so earlier tests do not starve later ones.
beforeEach(() => {
  enrollRateLimiter.reset()
})

afterAll(async () => {
  await pool.end()
})

interface Facility {
  siteId: string
  readerUser: string
  readerDevice: string
  reader: { token: string; personSession: string }
}

async function facility(): Promise<Facility> {
  const siteId = `test-site-fhir-${randomUUID()}`
  const readerUser = randomUUID()
  const readerDevice = randomUUID()
  // ItAdmin holds `fhir:read` (packages/api-contract/src/rbac.ts).
  const reader = await bindDeviceToRole(pool, siteId, readerDevice, readerUser, 'ItAdmin')
  return { siteId, readerUser, readerDevice, reader }
}

/** The reader as the routes pass it to the service, for walking an export page by page. */
const readerAuth = (f: Facility): FhirReadAuth => ({
  siteId: f.siteId,
  deviceId: f.readerDevice,
  userId: f.readerUser,
  sessionId: `${f.readerUser}:test`,
  mayReadSensitive: true,
})

/** Every page of an export of `pageSize` resources, from the first to the one with no next. */
async function walkPages(
  f: Facility,
  pageSize: number,
  opts: { patientIds?: string[]; types?: FhirReadResourceType[] } = {},
): Promise<{ ids: string[][]; cursors: FhirExportCursor[] }> {
  const ids: string[][] = []
  const cursors: FhirExportCursor[] = []
  let after: FhirExportCursor | undefined
  for (let page = 0; page < 100; page++) {
    const result = await bulkExportFhirAudited(pool, readerAuth(f), { ...opts, after, pageSize })
    if (result.status !== 'ok') throw new Error(result.status)
    ids.push(result.resources.map((r) => r.id))
    if (!result.next) return { ids, cursors }
    cursors.push(result.next)
    after = result.next
  }
  throw new Error('the export never ended')
}

/** Encrypted at rest with `subject_id` set, as the push path stores. */
async function store(
  siteId: string,
  id: string,
  kind: string,
  payload: Record<string, unknown>,
  subjectId: string,
): Promise<void> {
  const stored = encryptPayload(KEYRING, siteId, {
    id,
    kind,
    siteId,
    version: 1,
    updatedAt: UPDATED_AT,
    updatedAtHlc: '0000000300:0000:dev',
    ...payload,
  })
  await pool.query(
    `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, subject_id)
     VALUES ($1, $2, $3, $4, 1, $5, $6)`,
    [id, siteId, kind, JSON.stringify(stored), `0000000300:0000:${id}`, subjectId],
  )
}

/** Patient with identity in the vault and clinical stub in `entities` (push-path shape). */
async function patient(
  siteId: string,
  family: string,
  form: Record<string, unknown> = {},
): Promise<string> {
  const id = randomUUID()
  const clinical = await withTenant(pool, siteId, (client) =>
    partitionAndStorePatientIdentity(
      client,
      siteId,
      id,
      {
        readableId: `CSK-${family}`,
        family,
        given: ['Test'],
        gender: 'female',
        birthDate: '1990-01-01',
        bloodGroup: 'O',
        ...form,
      },
      requireIdentityKeyring(),
    ),
  )
  await store(siteId, id, 'Patient', clinical, id)
  return id
}

async function allergy(f: Facility, patientId: string, label: string): Promise<string> {
  const id = randomUUID()
  await store(
    f.siteId,
    id,
    'AllergyIntolerance',
    {
      patientId,
      allergenCode: 'PEN',
      allergenLabel: label,
      category: 'medication',
      clinicalStatus: 'active',
      verificationStatus: 'confirmed',
      criticality: 'high',
      recordedAt: UPDATED_AT,
      recordedBy: f.readerUser,
    },
    patientId,
  )
  return id
}

interface ChartIds {
  patient: string
  other: string
  third: string
  encounter: string
  observation: string
  condition: string
  procedure: string
  allergy: string
  prescription: string
  appointment: string
  report: string
  attachment: string
  otherAllergy: string
  thirdAllergy: string
}

async function chartedFacility(): Promise<Facility & { ids: ChartIds }> {
  const f = await facility()
  const keita = await patient(f.siteId, 'Keita')
  const traore = await patient(f.siteId, 'Traore')
  const diallo = await patient(f.siteId, 'Diallo')
  const ids = {
    patient: keita,
    other: traore,
    third: diallo,
    encounter: randomUUID(),
    observation: randomUUID(),
    condition: randomUUID(),
    procedure: randomUUID(),
    allergy: await allergy(f, keita, 'Penicillin'),
    prescription: randomUUID(),
    appointment: randomUUID(),
    report: randomUUID(),
    attachment: randomUUID(),
    otherAllergy: await allergy(f, traore, 'Aspirin'),
    thirdAllergy: await allergy(f, diallo, 'Latex'),
  }
  const ofKeita = (id: string, kind: string, payload: Record<string, unknown>) =>
    store(f.siteId, id, kind, { patientId: keita, ...payload }, keita)
  await ofKeita(ids.encounter, 'Encounter', {
    type: {
      coding: [{ system: CODE_SYSTEM.encounterType, code: 'CPN1' }],
    },
    status: 'finished',
    periodStart: UPDATED_AT,
  })
  await ofKeita(ids.observation, 'Observation', {
    encounterId: ids.encounter,
    status: 'final',
    code: {
      coding: [{ system: CODE_SYSTEM.local, code: 'TAS' }],
      text: 'TAS',
    },
    valueType: 'quantity',
    value: 120,
    effectiveDateTime: UPDATED_AT,
  })
  await ofKeita(ids.condition, 'Condition', {
    clinicalStatus: 'active',
    recordedAt: UPDATED_AT,
    code: 'HTA',
    label: 'Hypertension',
    icd10: 'U99.0',
  })
  await ofKeita(ids.procedure, 'Procedure', {
    status: 'completed',
    performedAt: UPDATED_AT,
    code: 'ACT-1',
    label: 'Suture',
    category: 'minor-surgery',
  })
  await ofKeita(ids.prescription, 'Prescription', {
    prescriberId: f.readerUser,
    prescribedAt: UPDATED_AT,
    status: 'active',
    lines: [{ label: 'Paracetamol 500 mg', dosage: '1 cp x3/j', code: 'MED-1' }],
  })
  await ofKeita(ids.appointment, 'Appointment', {
    programId: 'general-medicine',
    scheduledStart: '2026-09-01T09:00:00',
    status: 'completed',
    encounterId: ids.encounter,
  })
  await ofKeita(ids.report, 'ClinicalReport', {
    authorId: f.readerUser,
    authorName: 'Dr A',
    title: 'Report',
    narrative: 'Hello',
    status: 'final',
  })
  await ofKeita(ids.attachment, 'Attachment', {
    contentType: 'image/jpeg',
    filename: 'x.jpg',
    sizeBytes: 1,
    storageKey: 'k',
  })
  return { ...f, ids }
}

/** Original stays `active` in storage; only projection that sees the revision marks it replaced. */
async function revisedPrescription(f: Facility) {
  const patientId = await patient(f.siteId, 'Revised')
  const original = randomUUID()
  const revision = randomUUID()
  const rx = (extra: Record<string, unknown>) => ({
    patientId,
    prescriberId: f.readerUser,
    prescribedAt: UPDATED_AT,
    status: 'active',
    lines: [{ label: 'Amoxicilline 500 mg', dosage: '1 cp x3/j', code: 'MED-2' }],
    ...extra,
  })
  await store(f.siteId, original, 'Prescription', rx({}), patientId)
  await store(f.siteId, revision, 'Prescription', rx({ supersedes: original }), patientId)
  return { patientId, original, revision }
}

/** What a merge leaves: the duplicate deleted and pointing at its survivor, its rows where they were. */
async function mergeInto(siteId: string, duplicateId: string, survivorId: string): Promise<void> {
  const stored = encryptPayload(KEYRING, siteId, {
    id: duplicateId,
    kind: 'Patient',
    siteId,
    version: 2,
    updatedAt: UPDATED_AT,
    updatedAtHlc: '0000000400:0000:dev',
    deletedAt: UPDATED_AT,
    mergedInto: survivorId,
  })
  await pool.query(
    `UPDATE entities SET payload = $3, version = 2, deleted_at = $4
      WHERE site_id = $1 AND id = $2::uuid AND entity_type = 'Patient'`,
    [siteId, duplicateId, JSON.stringify(stored), UPDATED_AT],
  )
}

/** A record that absorbed two duplicates, one through the other, each with an allergy of its own. */
async function mergedChart() {
  const f = await facility()
  const [survivor, middle, first, stranger] = [
    await patient(f.siteId, 'Survivor'),
    await patient(f.siteId, 'Middle'),
    await patient(f.siteId, 'First'),
    await patient(f.siteId, 'Stranger'),
  ]
  const allergies = {
    survivor: await allergy(f, survivor, 'Latex'),
    middle: await allergy(f, middle, 'Aspirin'),
    first: await allergy(f, first, 'Penicillin'),
    stranger: await allergy(f, stranger, 'Iodine'),
  }
  await mergeInto(f.siteId, first, middle)
  await mergeInto(f.siteId, middle, survivor)
  const whole = [allergies.survivor, allergies.middle, allergies.first].sort()
  return { ...f, survivor, middle, first, stranger, allergies, whole }
}

const headers = (f: Facility, extra: Record<string, string> = {}) =>
  syncAuthHeaders(f.reader.token, f.reader.personSession, extra)

const read = (f: Facility, path: string) =>
  createApp(pool).request(`${BASE}${path}`, { headers: headers(f) })

const postSearch = (f: Facility, type: string, body: string, query = '') =>
  createApp(pool).request(`${BASE}/${type}/_search${query}`, {
    method: 'POST',
    headers: headers(f, { 'Content-Type': 'application/x-www-form-urlencoded' }),
    body,
  })

const postExport = (f: Facility, path: string, parameter: unknown[]) =>
  createApp(pool).request(`${BASE}${path}`, {
    method: 'POST',
    headers: headers(f, { 'Content-Type': 'application/fhir+json' }),
    body: JSON.stringify({ resourceType: 'Parameters', parameter }),
  })

const patientParameter = (id: string) => ({
  name: 'patient',
  valueReference: { reference: `Patient/${id}` },
})

async function journalOf(f: Facility, run: () => Reply): Promise<{ res: Response; rows: JournalRow[] }> {
  const before = await pool.query<{ id: string }>(`SELECT id FROM access_audit WHERE site_id = $1`, [
    f.siteId,
  ])
  const seen = new Set(before.rows.map((r) => r.id))
  const res = await run()
  const after = await pool.query<JournalRow>(
    `SELECT id, action, target_type, target_id, user_id, session_id, request_id
       FROM access_audit WHERE site_id = $1 ORDER BY at, id`,
    [f.siteId],
  )
  return { res, rows: after.rows.filter((r) => !seen.has(r.id)) }
}

async function outcome(res: Response): Promise<OperationOutcome> {
  expect(res.headers.get('Content-Type')).toBe('application/fhir+json')
  const body = (await res.json()) as OperationOutcome
  expect(body.resourceType).toBe('OperationOutcome')
  return body
}

const entryIds = (bundle: Bundle) => bundle.entry.map((e) => e.resource.id)

const ndjson = (text: string): ExportLine[] =>
  text
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ExportLine)

describe('FHIR R4 read API', () => {
  describe('who may read', () => {
    it('refuses a role without fhir:read', async () => {
      const physician = await seedSignedInSite(pool)
      const patientId = await patient(physician.siteId, 'Keita')

      const res = await createApp(pool).request(`${BASE}/Patient/${patientId}`, {
        headers: syncAuthHeaders(physician.token, physician.personSession),
      })

      expect(res.status).toBe(403)
    })

    it('refuses a device bearer without a person session', async () => {
      const f = await facility()
      const patientId = await patient(f.siteId, 'Keita')

      const res = await createApp(pool).request(`${BASE}/Patient/${patientId}`, {
        headers: { Authorization: `Bearer ${f.reader.token}` },
      })

      expect(res.status).toBe(401)
    })
  })

  describe('read', () => {
    it.each<[string, string, (ids: ChartIds) => string]>([
      ['Patient', 'Patient', (ids) => ids.patient],
      ['Encounter', 'Encounter', (ids) => ids.encounter],
      ['Observation', 'Observation', (ids) => ids.observation],
      ['Condition', 'Condition', (ids) => ids.condition],
      ['Procedure', 'Procedure', (ids) => ids.procedure],
      ['AllergyIntolerance', 'AllergyIntolerance', (ids) => ids.allergy],
      ['MedicationRequest', 'MedicationRequest', (ids) => `${ids.prescription}-0`],
      ['Appointment', 'Appointment', (ids) => ids.appointment],
      ['DocumentReference (report)', 'DocumentReference', (ids) => `cr-${ids.report}`],
      ['DocumentReference (attachment)', 'DocumentReference', (ids) => `att-${ids.attachment}`],
    ])('reads %s and journals the patient it belongs to', async (_label, type, idOf) => {
      const chart = await chartedFacility()
      const id = idOf(chart.ids)

      const { res, rows } = await journalOf(chart, () => read(chart, `/${type}/${id}`))

      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toBe('application/fhir+json')
      expect(await res.json()).toMatchObject({ resourceType: type, id })
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        action: 'export',
        target_type: 'FhirRead',
        target_id: chart.ids.patient,
        user_id: chart.readerUser,
      })
      expect(rows[0].session_id).toMatch(new RegExp(`^${chart.readerUser}:\\d+$`))
      expect(rows[0].request_id).toMatch(/^[0-9a-f-]{36}$/)
    })

    it('rejoins the identity vault: a Patient read carries the name, sex and birth date the chart holds', async () => {
      // Without the vault rejoin, `entities` alone would project blood group and no name.
      const chart = await chartedFacility()

      const single = await read(chart, `/Patient/${chart.ids.patient}`)
      const searched = await postSearch(chart, 'Patient', `_id=${chart.ids.other}`)

      expect(await single.json()).toMatchObject({
        name: [{ family: 'Keita', given: ['Test'] }],
        gender: 'female',
        birthDate: '1990-01-01',
      })
      expect(((await searched.json()) as Bundle).entry[0].resource).toMatchObject({
        name: [{ family: 'Traore' }],
      })
    })

    it.each<[string, (ids: ChartIds) => string]>([
      ['a Patient id that is not a UUID', () => '/Patient/abc'],
      ['a Patient UUID of nobody', () => `/Patient/${randomUUID()}`],
      ['a MedicationRequest of no prescription', () => '/MedicationRequest/abc-0'],
      ['a MedicationRequest past the last line', (ids) => `/MedicationRequest/${ids.prescription}-7`],
      ['a report DocumentReference of no report', () => '/DocumentReference/cr-abc'],
      ['a DocumentReference without its kind prefix', (ids) => `/DocumentReference/${ids.report}`],
      ['an Encounter id that names an Observation', (ids) => `/Encounter/${ids.observation}`],
    ])('answers 404 with an OperationOutcome, and journals nothing, for %s', async (_label, pathOf) => {
      const chart = await chartedFacility()

      const { res, rows } = await journalOf(chart, () => read(chart, pathOf(chart.ids)))

      expect(res.status).toBe(404)
      expect((await outcome(res)).issue[0].code).toBe('not-found')
      expect(rows).toEqual([])
    })

    it('answers 400 invalid for a string that is not a FHIR id', async () => {
      const f = await facility()

      const res = await read(f, '/Patient/not%20an%20id')

      expect(res.status).toBe(400)
      expect((await outcome(res)).issue[0].code).toBe('invalid')
    })

    it('answers 404 not-supported for a resource type it does not serve', async () => {
      const f = await facility()

      const res = await read(f, `/Practitioner/${randomUUID()}`)

      expect(res.status).toBe(404)
      expect((await outcome(res)).issue[0].code).toBe('not-supported')
    })

    it('never echoes the requested id in an OperationOutcome', async () => {
      const f = await facility()
      const missing = randomUUID()

      const res = await read(f, `/Patient/${missing}`)

      expect(JSON.stringify(await outcome(res))).not.toContain(missing)
    })
  })

  describe('search', () => {
    it("finds a patient's allergies through the subject_id index, and journals the patient", async () => {
      const chart = await chartedFacility()

      const { res, rows } = await journalOf(chart, () =>
        postSearch(chart, 'AllergyIntolerance', `patient=Patient/${chart.ids.patient}`),
      )

      const bundle = (await res.json()) as Bundle
      expect(res.status).toBe(200)
      expect(bundle).toMatchObject({ resourceType: 'Bundle', type: 'searchset', total: 1 })
      expect(entryIds(bundle)).toEqual([chart.ids.allergy])
      expect(bundle.entry[0].resource).toMatchObject({ criticality: 'high' })
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ target_type: 'FhirRead', target_id: chart.ids.patient })
      expect(rows[0].session_id).toMatch(new RegExp(`^${chart.readerUser}:`))
    })

    // FHIR R4: `subject` where the resource has one, else `patient`; bare id is also a patient ref.
    it.each<[string, (ids: ChartIds) => string, (ids: ChartIds) => string[]]>([
      ['Encounter', (ids) => `subject=Patient/${ids.patient}`, (ids) => [ids.encounter]],
      ['Observation', (ids) => `subject=Patient/${ids.patient}`, (ids) => [ids.observation]],
      ['Condition', (ids) => `patient=Patient/${ids.patient}`, (ids) => [ids.condition]],
      ['Procedure', (ids) => `subject=Patient/${ids.patient}`, (ids) => [ids.procedure]],
      [
        'MedicationRequest',
        (ids) => `patient=Patient/${ids.patient}`,
        (ids) => [`${ids.prescription}-0`],
      ],
      ['Appointment', (ids) => `patient=Patient/${ids.patient}`, (ids) => [ids.appointment]],
      [
        'DocumentReference',
        (ids) => `patient=${ids.patient}`,
        (ids) => [`att-${ids.attachment}`, `cr-${ids.report}`],
      ],
    ])(
      "answers %s searches with the patient's own resources, and never another patient's",
      async (type, bodyOf, expectedOf) => {
        const chart = await chartedFacility()

        const res = await postSearch(chart, type, bodyOf(chart.ids))

        expect(res.status).toBe(200)
        expect(entryIds((await res.json()) as Bundle).sort()).toEqual(expectedOf(chart.ids).sort())
      },
    )

    it('finds a Patient by _id', async () => {
      const chart = await chartedFacility()

      const res = await postSearch(chart, 'Patient', `_id=${chart.ids.patient}`)

      const bundle = (await res.json()) as Bundle
      expect(bundle.total).toBe(1)
      expect(entryIds(bundle)).toEqual([chart.ids.patient])
    })

    it('finds no Patient, in an empty bundle, for an _id that names nobody', async () => {
      const chart = await chartedFacility()

      const res = await postSearch(chart, 'Patient', `_id=${randomUUID()}`)

      expect(((await res.json()) as Bundle).total).toBe(0)
    })

    it('reports every match in total, and returns no more than _count', async () => {
      const chart = await chartedFacility()

      const one = await postSearch(chart, 'DocumentReference', `patient=${chart.ids.patient}&_count=1`)
      const zero = await postSearch(chart, 'DocumentReference', `patient=${chart.ids.patient}&_count=0`)

      const bundle = (await one.json()) as Bundle
      expect(bundle.total).toBe(2)
      expect(bundle.entry).toHaveLength(1)
      expect(await zero.json()).toMatchObject({ total: 2, entry: [] })
    })

    it.each([
      ['a Patient UUID of nobody', `Patient/${randomUUID()}`],
      ['a bare id of nobody', 'abc'],
    ])(
      'answers 404, never an empty bundle, for a patient that is not a live record here: %s',
      async (_label, reference) => {
        const chart = await chartedFacility()

        const { res, rows } = await journalOf(chart, () =>
          postSearch(chart, 'AllergyIntolerance', `patient=${encodeURIComponent(reference)}`),
        )

        expect(res.status).toBe(404)
        expect((await outcome(res)).issue[0].code).toBe('not-found')
        expect(rows).toEqual([])
      },
    )

    it.each<[string, (f: Facility, patientId: string) => Reply]>([
      ['a GET search by patient', (f, id) => read(f, `/AllergyIntolerance?patient=${id}`)],
      ['a GET search by subject', (f, id) => read(f, `/Observation?subject=Patient/${id}`)],
      ['a GET Patient search by _id', (f, id) => read(f, `/Patient?_id=${id}`)],
      [
        'a POST search with the patient in its query string',
        (f, id) => postSearch(f, 'AllergyIntolerance', '', `?patient=${id}`),
      ],
    ])('refuses %s: no patient id travels in a URL', async (_label, request) => {
      const f = await facility()
      const patientId = await patient(f.siteId, 'Keita')

      const res = await request(f, patientId)

      const body = await outcome(res)
      expect(res.status).toBe(400)
      expect(body.issue[0].diagnostics).toContain('no patient id travels in a URL')
      expect(JSON.stringify(body)).not.toContain(patientId)
    })

    it('answers 400 required to a GET search that names no patient', async () => {
      const f = await facility()

      const res = await read(f, '/AllergyIntolerance')

      expect(res.status).toBe(400)
      expect((await outcome(res)).issue[0].code).toBe('required')
    })

    it.each<[string, string, (ids: ChartIds) => string]>([
      [
        'with a filter it does not support',
        'not-supported',
        (ids) => `patient=${ids.patient}&clinical-status=active`,
      ],
      ['by a parameter its type does not have', 'not-supported', (ids) => `subject=${ids.patient}`],
      ['naming a Practitioner as the patient', 'invalid', () => 'patient=Practitioner/x'],
      ['naming two patients', 'invalid', (ids) => `patient=${ids.patient}&patient=${ids.other}`],
      ['with a negative _count', 'invalid', (ids) => `patient=${ids.patient}&_count=-1`],
      ['asking for XML', 'not-supported', (ids) => `patient=${ids.patient}&_format=xml`],
      ['naming nothing', 'required', () => ''],
    ])('refuses a search %s (400 %s) instead of ignoring part of it', async (_label, code, bodyOf) => {
      const chart = await chartedFacility()

      const res = await postSearch(chart, 'AllergyIntolerance', bodyOf(chart.ids))

      expect(res.status).toBe(400)
      expect((await outcome(res)).issue[0].code).toBe(code)
    })

    it('refuses a search posted as JSON with 415', async () => {
      const f = await facility()
      const patientId = await patient(f.siteId, 'Keita')

      const res = await createApp(pool).request(`${BASE}/AllergyIntolerance/_search`, {
        method: 'POST',
        headers: headers(f, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ patient: patientId }),
      })

      expect(res.status).toBe(415)
    })

    it('emits no candidate ICD-10 coding (§7 — the server cannot see the pack approval)', async () => {
      const chart = await chartedFacility()

      const res = await postSearch(chart, 'Condition', `patient=${chart.ids.patient}`)

      const text = await res.text()
      expect(text).toContain('HTA')
      expect(text).not.toContain('U99.0')
      expect(text).not.toContain(EXTERNAL_SYSTEM.icd10)
    })
  })

  describe('$export', () => {
    it('exports the whole site and journals every patient the file carries, under one request', async () => {
      const chart = await chartedFacility()
      const { ids } = chart

      const { res, rows } = await journalOf(chart, () =>
        read(chart, '/$export?_type=Patient,AllergyIntolerance'),
      )

      const exported = ndjson(await res.text())
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toBe('application/fhir+ndjson')
      expect(res.headers.get('X-FHIR-Export-Truncated')).toBe('false')
      expect(new Set(exported.map((r) => r.resourceType))).toEqual(
        new Set(['Patient', 'AllergyIntolerance']),
      )
      expect(exported.map((r) => r.id).sort()).toEqual(
        [ids.patient, ids.other, ids.third, ids.allergy, ids.otherAllergy, ids.thirdAllergy].sort(),
      )
      expect(new Set(rows.map((r) => r.target_type))).toEqual(new Set(['FhirBulkExport']))
      expect(rows.map((r) => r.target_id).sort()).toEqual([ids.patient, ids.other, ids.third].sort())
      expect(new Set(rows.map((r) => r.request_id)).size).toBe(1)
      expect(rows.every((r) => r.session_id?.startsWith(`${chart.readerUser}:`))).toBe(true)
    })

    it("exports one patient's record from a Parameters body, and journals that patient", async () => {
      const chart = await chartedFacility()
      const { ids } = chart

      const { res, rows } = await journalOf(chart, () =>
        postExport(chart, '/Patient/$export', [patientParameter(ids.patient)]),
      )

      const exported = ndjson(await res.text())
      const exportedIds = exported.map((r) => r.id)
      expect(res.status).toBe(200)
      expect(exportedIds).toContain(ids.patient)
      expect(exportedIds).toContain(`${ids.prescription}-0`)
      expect(exportedIds).not.toContain(ids.other)
      expect(exportedIds).not.toContain(ids.otherAllergy)
      expect(exported[0]).toMatchObject({ resourceType: 'Patient', id: ids.patient })
      expect(exported).toHaveLength(10)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ target_type: 'FhirBulkExport', target_id: ids.patient })
    })

    it('exports one patient with _type and gzip', async () => {
      const chart = await chartedFacility()

      const res = await createApp(pool).request(`${BASE}/Patient/$export`, {
        method: 'POST',
        headers: headers(chart, {
          'Content-Type': 'application/fhir+json',
          'Accept-Encoding': 'gzip',
        }),
        body: JSON.stringify({
          resourceType: 'Parameters',
          parameter: [
            { name: '_type', valueString: 'AllergyIntolerance' },
            patientParameter(chart.ids.third),
          ],
        }),
      })

      const text = gunzipSync(Buffer.from(await res.arrayBuffer())).toString('utf8')
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Encoding')).toBe('gzip')
      expect(ndjson(text).map((r) => r.id)).toEqual([chart.ids.thirdAllergy])
    })

    it('walks the whole site page by page: every resource once, in the order of one export', async () => {
      const chart = await chartedFacility()
      const whole = await bulkExportFhirAudited(pool, readerAuth(chart), {})

      const { ids } = await walkPages(chart, 2)

      expect(whole).toMatchObject({ status: 'ok', next: null })
      const all = whole.status === 'ok' ? whole.resources.map((r) => r.id) : []
      expect(all.length).toBeGreaterThan(6)
      expect(ids.length).toBeGreaterThan(3)
      expect(ids.flat()).toEqual(all)
      // A page ends between rows: over the size only by the lines of its last row (a prescription).
      expect(ids.every((page) => page.length <= 2 + 1)).toBe(true)
    })

    it("walks one patient's export page by page, and journals that patient on each page", async () => {
      const chart = await chartedFacility()
      const patientIds = [chart.ids.patient]
      const whole = await bulkExportFhirAudited(pool, readerAuth(chart), { patientIds })

      const { rows } = await journalOf(chart, async () => {
        const walked = await walkPages(chart, 3, { patientIds })
        expect(walked.ids.flat()).toEqual(whole.status === 'ok' ? whole.resources.map((r) => r.id) : [])
        return new Response(null)
      })

      expect(rows.length).toBeGreaterThan(1)
      expect(rows.every((r) => r.target_id === chart.ids.patient)).toBe(true)
    })

    it('serves the next page to the cursor it returned, in a Parameters body', async () => {
      const chart = await chartedFacility()
      const { ids, cursors } = await walkPages(chart, 1, { types: ['Patient'] })
      const cursor = encodeExportCursor(cursors[0])

      const first = await read(chart, '/$export?_type=Patient')
      const byPost = await postExport(chart, '/$export', [
        { name: '_type', valueString: 'Patient' },
        { name: '_cursor', valueString: cursor },
      ])

      expect(first.headers.get('X-FHIR-Export-Truncated')).toBe('false')
      expect(first.headers.get('X-FHIR-Export-Next-Cursor')).toBeNull()
      expect(ndjson(await byPost.text()).map((r) => r.id)).toEqual(ids.slice(1).flat())
    })

    it('refuses a cursor in the URL: it names the last record of its page, here a patient', async () => {
      const chart = await chartedFacility()
      const { cursors } = await walkPages(chart, 1, { types: ['Patient'] })

      const res = await read(chart, `/$export?_type=Patient&_cursor=${encodeExportCursor(cursors[0])}`)

      expect([chart.ids.patient, chart.ids.other, chart.ids.third]).toContain(cursors[0].id)
      expect(res.status).toBe(400)
      expect((await outcome(res)).issue[0].diagnostics).toContain('no record id travels in a URL')
    })

    it('announces a next page in its headers when a page is full', async () => {
      const chart = await chartedFacility()
      const page = await bulkExportFhirAudited(pool, readerAuth(chart), { pageSize: 1 })

      expect(page).toMatchObject({ status: 'ok', next: expect.any(Object) })
    })

    it('refuses a cursor of another _type list, instead of starting over or skipping', async () => {
      const chart = await chartedFacility()
      const { cursors } = await walkPages(chart, 1, { types: ['Patient'] })

      const res = await postExport(chart, '/$export', [
        { name: '_type', valueString: 'AllergyIntolerance' },
        { name: '_cursor', valueString: encodeExportCursor(cursors[0]) },
      ])

      expect(res.status).toBe(400)
      expect((await outcome(res)).issue[0].diagnostics).toContain('_cursor')
    })

    it('refuses it even when the two lists share the kind it stopped at', async () => {
      const chart = await chartedFacility()
      const { cursors } = await walkPages(chart, 1, { types: ['Condition', 'AllergyIntolerance'] })
      const onCondition = cursors.find((c) => c.kind === 'Condition')!
      const exportOf = (types: string) =>
        postExport(chart, '/$export', [
          { name: '_type', valueString: types },
          { name: '_cursor', valueString: encodeExportCursor(onCondition) },
        ])

      // Patients come before conditions: resumed there, the file would hold none, and not say so.
      expect((await exportOf('Condition,Patient')).status).toBe(400)
      expect((await exportOf('AllergyIntolerance,Condition')).status).toBe(200)
    })

    it.each<[string, (patientId: string) => string]>([
      ['as patient', (id) => `/$export?patient=${id}`],
      ['as patient of a Patient export', (id) => `/Patient/$export?patient=Patient/${id}`],
      ['as _id', (id) => `/$export?_id=${id}`],
    ])('refuses an export naming its patient in the URL %s', async (_label, pathOf) => {
      const f = await facility()
      const patientId = await patient(f.siteId, 'Keita')

      const res = await read(f, pathOf(patientId))

      expect(res.status).toBe(400)
      expect((await outcome(res)).issue[0].diagnostics).toContain('no patient id travels in a URL')
    })

    it('refuses a patient on the system-level export', async () => {
      const f = await facility()
      const patientId = await patient(f.siteId, 'Keita')

      const res = await postExport(f, '/$export', [patientParameter(patientId)])

      expect(res.status).toBe(400)
      expect((await outcome(res)).issue[0].code).toBe('not-supported')
    })

    it.each<[string, number, (f: Facility) => Reply]>([
      ['an unknown _type', 400, (f) => read(f, '/$export?_type=Foo')],
      ['an unsupported parameter', 400, (f) => read(f, '/$export?_since=2026-01-01')],
      [
        'a cursor this server did not write',
        400,
        (f) => postExport(f, '/$export', [{ name: '_cursor', valueString: 'not-a-cursor' }]),
      ],
      [
        'a cursor naming a row that is not a uuid',
        400,
        (f) =>
          postExport(f, '/$export', [
            {
              name: '_cursor',
              valueString: Buffer.from(JSON.stringify(['Patient', 'h', "1' OR 1=1"])).toString(
                'base64url',
              ),
            },
          ]),
      ],
      [
        'a patient who is not a record here',
        404,
        (f) => postExport(f, '/Patient/$export', [patientParameter(randomUUID())]),
      ],
      [
        'a body that is not a Parameters resource',
        400,
        (f) =>
          createApp(pool).request(`${BASE}/Patient/$export`, {
            method: 'POST',
            headers: headers(f, { 'Content-Type': 'application/fhir+json' }),
            body: JSON.stringify({ resourceType: 'Bundle' }),
          }),
      ],
    ])(
      'refuses an export with %s (%i) instead of exporting more than asked',
      async (_label, status, request) => {
        const f = await facility()

        const res = await request(f)

        expect(res.status).toBe(status)
      },
    )
  })

  // Projection must mark the superseded order stopped, or a receiver holds two running orders.
  describe('allergies typed as free text on the identity form', () => {
    const typed = async () => {
      const f = await facility()
      const id = await patient(f.siteId, 'Typed', { allergiesSummary: ' Pénicilline (choc) ' })
      return { ...f, id, summaryId: `${id}-allergy-summary` }
    }

    it('answers a search, where nothing coded is recorded', async () => {
      const f = await typed()

      const res = await postSearch(f, 'AllergyIntolerance', `patient=Patient/${f.id}`)

      const bundle = (await res.json()) as Bundle
      expect(bundle.total).toBe(1)
      expect(bundle.entry[0].resource).toMatchObject({
        resourceType: 'AllergyIntolerance',
        id: f.summaryId,
        code: { text: 'Pénicilline (choc)' },
        verificationStatus: { coding: [expect.objectContaining({ code: 'unconfirmed' })] },
        patient: { reference: `Patient/${f.id}` },
      })
    })

    it('stands beside the coded ones, and a Patient search stays a search of patients', async () => {
      const f = await typed()
      const coded = await allergy(f, f.id, 'Latex')

      const allergies = (await (
        await postSearch(f, 'AllergyIntolerance', `patient=Patient/${f.id}`)
      ).json()) as Bundle
      const patients = (await (await postSearch(f, 'Patient', `_id=${f.id}`)).json()) as Bundle

      expect(entryIds(allergies).sort()).toEqual([coded, f.summaryId].sort())
      expect(entryIds(patients)).toEqual([f.id])
    })

    it('is read by its own id, and journalled against the patient', async () => {
      const f = await typed()

      const { res, rows } = await journalOf(f, () => read(f, `/AllergyIntolerance/${f.summaryId}`))

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ id: f.summaryId, code: { text: 'Pénicilline (choc)' } })
      expect(rows.map((r) => r.target_id)).toEqual([f.id])
    })

    it('is not found for a patient whose form says nothing, nor under the patient’s own id', async () => {
      const f = await typed()
      const silent = await patient(f.siteId, 'Silent', { allergiesSummary: '  ' })

      for (const id of [`${silent}-allergy-summary`, 'nobody-allergy-summary', f.id]) {
        expect((await read(f, `/AllergyIntolerance/${id}`)).status).toBe(404)
      }
    })

    it('leaves with an export of allergies alone, without the patient it comes from', async () => {
      const f = await typed()
      const res = await read(f, '/$export?_type=AllergyIntolerance')
      expect(ndjson(await res.text()).map((r) => r.id)).toEqual([f.summaryId])
    })
  })

  describe('a record that absorbed a duplicate', () => {
    it("searches with the duplicates' rows, under the surviving patient", async () => {
      const chart = await mergedChart()

      const { res, rows } = await journalOf(chart, () =>
        postSearch(chart, 'AllergyIntolerance', `patient=Patient/${chart.survivor}`),
      )

      const bundle = (await res.json()) as Bundle
      expect(res.status).toBe(200)
      expect(bundle.total).toBe(3)
      expect(entryIds(bundle).sort()).toEqual(chart.whole)
      expect(bundle.entry.map((e) => e.resource.patient)).toEqual(
        Array(3).fill(expect.objectContaining({ reference: `Patient/${chart.survivor}` })),
      )
      expect(rows.map((r) => r.target_id)).toEqual([chart.survivor])
    })

    it('reads a row noted on the duplicate under the surviving patient, and journals that patient', async () => {
      const chart = await mergedChart()

      const { res, rows } = await journalOf(chart, () =>
        read(chart, `/AllergyIntolerance/${chart.allergies.first}`),
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ patient: { reference: `Patient/${chart.survivor}` } })
      expect(rows.map((r) => r.target_id)).toEqual([chart.survivor])
    })

    it('answers 404 to a search that names the duplicate', async () => {
      const chart = await mergedChart()
      const res = await postSearch(chart, 'AllergyIntolerance', `patient=Patient/${chart.first}`)
      expect(res.status).toBe(404)
    })

    it("exports the patient with the duplicates' rows, and not another patient's", async () => {
      const chart = await mergedChart()

      const { res, rows } = await journalOf(chart, () =>
        postExport(chart, '/Patient/$export', [patientParameter(chart.survivor)]),
      )

      const exported = ndjson(await res.text())
      expect(exported.map((r) => r.id).sort()).toEqual([chart.survivor, ...chart.whole].sort())
      expect(rows.map((r) => r.target_id)).toEqual([chart.survivor])
    })

    it('exports the whole site with no row left under a patient the file does not carry', async () => {
      const chart = await mergedChart()

      const { res, rows } = await journalOf(chart, () => read(chart, '/$export'))

      const exported = ndjson(await res.text())
      const patients = exported.filter((r) => r.resourceType === 'Patient').map((r) => r.id)
      const named = exported
        .filter((r) => r.resourceType === 'AllergyIntolerance')
        .map((r) => (r.patient as { reference: string }).reference.replace('Patient/', ''))
      expect(patients.sort()).toEqual([chart.survivor, chart.stranger].sort())
      expect(named).toHaveLength(4)
      expect([...new Set(named)].sort()).toEqual(patients)
      expect(rows.map((r) => r.target_id).sort()).toEqual(patients)
    })

    it('refuses the search when a deleted record no longer decrypts, instead of answering short', async () => {
      const chart = await mergedChart()
      await pool.query(
        `UPDATE entities SET payload = jsonb_build_object('enc', 'unreadable')
          WHERE site_id = $1 AND id = $2::uuid`,
        [chart.siteId, chart.first],
      )

      const { res, rows } = await journalOf(chart, () =>
        postSearch(chart, 'AllergyIntolerance', `patient=Patient/${chart.survivor}`),
      )

      expect(res.status).toBe(500)
      expect(rows).toEqual([])
    })
  })

  describe('a prescription a revision replaced', () => {
    it('reads as stopped', async () => {
      const f = await facility()
      const rx = await revisedPrescription(f)

      const res = await read(f, `/MedicationRequest/${rx.original}-0`)

      expect(await res.json()).toMatchObject({ status: 'stopped' })
    })

    it('searches as stopped, beside an active revision that links to it', async () => {
      const f = await facility()
      const rx = await revisedPrescription(f)

      const res = await postSearch(f, 'MedicationRequest', `patient=Patient/${rx.patientId}`)

      const bundle = (await res.json()) as Bundle
      const byId = new Map(bundle.entry.map((e) => [e.resource.id, e.resource]))
      expect(byId.get(`${rx.original}-0`)?.status).toBe('stopped')
      expect(byId.get(`${rx.revision}-0`)?.status).toBe('active')
      expect(byId.get(`${rx.revision}-0`)?.priorPrescription).toEqual({
        reference: `MedicationRequest/${rx.original}-0`,
      })
    })

    it('exports as stopped', async () => {
      const f = await facility()
      const rx = await revisedPrescription(f)

      const res = await postExport(f, '/Patient/$export', [patientParameter(rx.patientId)])

      const exported = ndjson(await res.text())
      expect(exported.find((r) => r.id === `${rx.original}-0`)).toMatchObject({
        resourceType: 'MedicationRequest',
        status: 'stopped',
      })
    })
  })

  it('serves a CapabilityStatement as application/fhir+json', async () => {
    const f = await facility()

    const res = await read(f, '/metadata')

    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/fhir+json')
    expect(await res.json()).toMatchObject({ resourceType: 'CapabilityStatement' })
  })

  it('serves only the types of the modules the facility bought', async () => {
    const chart = await chartedFacility()
    await pool.query(`UPDATE sites SET config = $2::jsonb WHERE id = $1`, [
      chart.siteId,
      JSON.stringify({ moduleEntitlements: 'explicit', moduleFlags: { agenda: true } }),
    ])

    const metadata = (await (await read(chart, '/metadata')).json()) as {
      rest: { resource: { type: string }[] }[]
    }
    const allergy = await read(chart, `/AllergyIntolerance/${chart.ids.allergy}`)
    const searched = await postSearch(chart, 'Observation', `patient=${chart.ids.patient}`)
    const asked = await read(chart, '/$export?_type=Observation')
    const whole = await read(chart, '/$export')

    expect(metadata.rest[0].resource.map((r) => r.type).sort()).toEqual(['Appointment', 'Patient'])
    expect(allergy.status).toBe(404)
    expect((await outcome(allergy)).issue[0].code).toBe('not-supported')
    expect(searched.status).toBe(404)
    expect(asked.status).toBe(400)
    // The chart rows are still stored: what the modules close is the door, and the export with it.
    expect([...new Set(ndjson(await whole.text()).map((r) => r.resourceType))].sort()).toEqual([
      'Appointment',
      'Patient',
    ])
  })

  it('writes no patient id to any log line of a read, a refusal or a miss', async () => {
    const chart = await chartedFacility()
    const written: string[] = []
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      written.push(String(chunk))
      return true
    })
    onTestFinished(() => stdout.mockRestore())

    await read(chart, `/Patient/${chart.ids.patient}`)
    await read(chart, `/AllergyIntolerance?patient=${chart.ids.patient}`)
    await read(chart, `/Patient/${chart.ids.other}x`)
    await createApp(pool).request(`${BASE}/Patient/${chart.ids.patient}`, {
      headers: { Authorization: `Bearer ${chart.reader.token}` },
    })

    const log = written.join('')
    const accessLines = written.filter((line) => line.includes('request_completed'))
    expect(accessLines.length).toBeGreaterThanOrEqual(4)
    expect(log).not.toContain(chart.ids.patient)
    expect(log).not.toContain(chart.ids.other)
    expect(accessLines.some((line) => line.includes('/api/v1/fhir/R4/:resourceType/:id'))).toBe(true)
  })
})
