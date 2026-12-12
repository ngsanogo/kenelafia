/** Runs under a session DEK, so that a sealed field read off the raw row shows as missing. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { generateDek, importDek } from '@/core/keyvault'
import { getConcept, getValueSet } from '@/clinical/registry'
import { ForbiddenError } from '@kenelafia/api-contract'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import type { Patient } from '@kenelafia/domain/entities'
import type { FhirDocument } from '@/fhir/patientSummary'
import { listAccessLog } from './accessLog'
import { recordAllergy, resolveAllergy } from './allergies'
import { markEncounterSensitive, startEncounter } from './clinical'
import { markConditionEnteredInError, recordCondition, resolveCondition } from './conditions'
import { ExportReasonRequiredError } from './exportReason'
import type { FhirExportContext } from './fhirExport'
import { recordImmunization, recordImmunizationNotGiven } from './immunizations'
import { SessionKeyProvider } from './keyProvider'
import { closeMedicationStatement, recordMedicationStatement } from './medicationStatements'
import { mergePatients } from './patients'
import { openPregnancy } from './pregnancy'
import { exportPatientSummary } from './patientSummaryExport'
import { prescribe } from './prescriptions'
import { makeRepositories, type Repositories } from './repositories'
import type { WriteContext } from './repository'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string

const ctx: WriteContext = { siteId: 's', deviceId: 'd', userId: 'u', role: 'Physician' }
const merger: WriteContext = { ...ctx, role: 'ItAdmin' }
const admin: FhirExportContext = {
  role: 'ItAdmin',
  permissionOverrides: null,
  actor: { siteId: 's', deviceId: 'd', userId: 'u', userName: 'Dr Sup', role: 'ItAdmin' },
  reason: 'transfer to the referral hospital',
}

beforeEach(async () => {
  dbName = `test-summary-export-${dbCounter++}`
  db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: '00000000-0000-4000-8000-000000000001',
    name: 'CSCOM Test',
    codePrefix: 'CSK',
    createdAt: '2026-01-01T00:00:00.000Z',
    enrolledBy: 'u',
  } satisfies SiteSingleton)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

const newPatient = (over: Partial<Patient> = {}) =>
  repos.patients.create(
    {
      family: 'Diallo',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1996-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
      ...over,
    },
    merger,
  )
const visit = (patientId: string) =>
  startEncounter(
    db,
    repos,
    { patientId, typeCode: 'CONSULTATION', typeLabel: 'Consultation', at: '2026-12-01T09:00:00.000Z' },
    ctx,
  )

/** Two diagnoses as the registry has them: the catalogue is a draft, and its codes may change. */
const [first, second] =
  getValueSet(getConcept('diagnostic-general')?.answerSet ?? '')?.answers.map((a) => a.code) ?? []

/** One fact of each kind, told apart by what it names. */
async function noteEverything(patientId: string, encounterId: string) {
  await recordCondition(
    db,
    repos,
    { patientId, encounterId, conceptCode: 'diagnostic-general', code: first },
    ctx,
  )
  await recordAllergy(db, repos, { patientId, encounterId, allergenCode: 'LATEX' }, ctx)
  await prescribe(
    db,
    repos,
    { patientId, encounterId, lines: [{ label: 'Amlodipine 5 mg', dosage: '1 cp le matin' }] },
    ctx,
  )
  await recordMedicationStatement(
    db,
    repos,
    { patientId, encounterId, label: 'Tisane de kinkéliba', source: 'traditional' },
    ctx,
  )
  await recordImmunization(db, repos, { patientId, encounterId, vaccineCode: 'VAC-BCG' }, ctx)
}

const CLINICAL = [
  'Condition',
  'AllergyIntolerance',
  'MedicationRequest',
  'MedicationStatement',
  'Immunization',
]
const clinical = (doc: FhirDocument) =>
  doc.entry.map((e) => e.resource.resourceType).filter((type) => CLINICAL.includes(type))
const summaryOf = async (patientId: string) =>
  (await exportPatientSummary(db, repos, patientId, admin)).document

describe('exportPatientSummary — the gate', () => {
  it('refuses without the right, and without a reason', async () => {
    const patient = await newPatient()
    await expect(
      exportPatientSummary(db, repos, patient.id, { ...admin, role: 'Physician' }),
    ).rejects.toBeInstanceOf(ForbiddenError)
    await expect(
      exportPatientSummary(db, repos, patient.id, { ...admin, reason: '  ' }),
    ).rejects.toBeInstanceOf(ExportReasonRequiredError)
    expect(await listAccessLog(db, 100, repos.keyProvider)).toEqual([])
  })

  it('leaves a trace with its reason', async () => {
    const patient = await newPatient()
    await summaryOf(patient.id)
    expect(await listAccessLog(db, 100, repos.keyProvider)).toMatchObject([
      { action: 'export', targetType: 'Patient', targetId: patient.id, reason: admin.reason },
    ])
  })
})

describe('exportPatientSummary — what leaves', () => {
  it('reads each list of the record, deciphered, and signs with the facility', async () => {
    const patient = await newPatient()
    await noteEverything(patient.id, (await visit(patient.id)).id)

    const doc = await summaryOf(patient.id)
    expect(clinical(doc).sort()).toEqual([...CLINICAL].sort())
    const text = JSON.stringify(doc)
    for (const named of ['CSCOM Test', 'Latex', 'Amlodipine 5 mg', 'Tisane de kinkéliba', 'BCG']) {
      expect(text).toContain(named)
    }
  })

  it('says the ongoing pregnancy', async () => {
    const patient = await newPatient()
    expect(JSON.stringify(await summaryOf(patient.id))).not.toContain('Grossesse')
    const { edd } = await openPregnancy(db, repos, patient.id, { lmp: '2026-09-01' }, ctx)
    expect(edd).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(JSON.stringify(await summaryOf(patient.id))).toContain(`terme prévu le ${edd}`)
  })

  it('keeps a resolved problem apart, and drops what is over or was entered by mistake', async () => {
    const patient = await newPatient()
    const note = (code: string) =>
      recordCondition(db, repos, { patientId: patient.id, conceptCode: 'diagnostic-general', code }, ctx)
    await resolveCondition(db, repos, (await note(first)).id, ctx, '2026-06-01')
    await markConditionEnteredInError(db, repos, (await note(second)).id, ctx)
    const allergy = await recordAllergy(db, repos, { patientId: patient.id, allergenCode: 'LATEX' }, ctx)
    await resolveAllergy(db, repos, allergy.id, ctx)
    const tisane = await recordMedicationStatement(
      db,
      repos,
      { patientId: patient.id, label: 'Tisane', source: 'traditional' },
      ctx,
    )
    await closeMedicationStatement(db, repos, tisane.id, 'stopped', ctx)
    await recordImmunizationNotGiven(
      db,
      repos,
      { patientId: patient.id, vaccineCode: 'VAC-BCG', reason: 'rupture' },
      ctx,
    )

    const doc = await summaryOf(patient.id)
    expect(clinical(doc)).toEqual(['Condition'])
    expect(doc.entry.map((e) => e.resource).find((r) => r.resourceType === 'Condition')).toMatchObject({
      clinicalStatus: { coding: [{ code: 'resolved' }] },
    })
  })

  it('speaks for the whole record when it absorbed a duplicate', async () => {
    const survivor = await newPatient()
    const duplicate = await newPatient()
    await noteEverything(duplicate.id, (await visit(duplicate.id)).id)
    await mergePatients(db, repos, survivor.id, duplicate.id, merger)

    const doc = await summaryOf(survivor.id)
    expect(clinical(doc).sort()).toEqual([...CLINICAL].sort())
    expect(JSON.stringify(doc)).not.toContain(duplicate.id)
  })
})

describe('exportPatientSummary — a sensitive visit never leaves its establishment', () => {
  it('leaves out everything noted during one, and keeps what was noted elsewhere', async () => {
    const patient = await newPatient()
    const sensitive = await visit(patient.id)
    await noteEverything(patient.id, sensitive.id)
    await recordAllergy(db, repos, { patientId: patient.id, allergenCode: 'PENICILLINE' }, ctx)
    await markEncounterSensitive(db, repos, sensitive.id, true, ctx)

    const doc = await summaryOf(patient.id)
    expect(clinical(doc)).toEqual(['AllergyIntolerance'])
    const text = JSON.stringify(doc)
    expect(text).toContain('nicilline')
    for (const held of ['Latex', 'Amlodipine', 'kinkéliba', 'BCG']) expect(text).not.toContain(held)
  })

  it('does so for the visits of an absorbed duplicate too', async () => {
    const survivor = await newPatient()
    const duplicate = await newPatient()
    const sensitive = await visit(duplicate.id)
    await noteEverything(duplicate.id, sensitive.id)
    await markEncounterSensitive(db, repos, sensitive.id, true, ctx)
    await mergePatients(db, repos, survivor.id, duplicate.id, merger)

    expect(clinical(await summaryOf(survivor.id))).toEqual([])
  })
})
