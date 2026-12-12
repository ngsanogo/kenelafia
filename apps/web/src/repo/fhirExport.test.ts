/**
 * Runs under a session DEK: without one, every sealed field would read back off the raw row and
 * this suite would pass regardless of whether the export actually decrypts anything.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { openPregnancy } from './pregnancy'
import { markEncounterSensitive, startEncounter, recordObservation, saveObservation } from './clinical'
import { openLabor, completeDelivery } from './deliveries'
import { exportPatientFhir, type FhirExportContext } from './fhirExport'
import { mergePatients } from './patients'
import { listAccessLog } from './accessLog'
import { recordAllergy } from './allergies'
import { recordConsent } from './consent'
import { createReportDraft, finalizeReport } from './reports'
import { addAttachment } from './attachments'
import { ensureFormDefinitionSnapshot } from './formResponse'
import { CPN_FORM } from '@/clinical/cpnForm'
import { ForbiddenError } from '@kenelafia/api-contract'
import { EXTENSION } from '@kenelafia/domain/fhir/namespace'
import {
  __resetContentTrustForTests,
  __setContentTrustForTests,
  type ContentTrustResult,
} from '@/clinical/contentTrust'
import type { WriteContext } from './repository'
import { recordMedicationStatement } from './medicationStatements'
import type { Patient } from '@kenelafia/domain/entities'

// An operator's coding pack with a made-up code from U90–U99 (assigned to no diagnosis).
vi.mock('@/clinical/coding-pack.json', () => ({
  default: {
    format: 'kenelafia-coding-pack',
    v: 1,
    icd10: { 'VS_DIAGNOSTIC_OBSTETRICAL/PREECLAMPSIE': 'U98.1' },
  },
}))

/** Clinical content signed and approved (lifts the diagnosis-disclosure barrier). */
function approvedTrust(): ContentTrustResult {
  return {
    state: 'verified-approved',
    status: {
      status: 'clinician-approved',
      approvedBy: 'Dr Test',
      country: 'ML',
      approvedAt: '2026-07-12',
      contentVersion: '0.2.0',
    },
    integrityFailure: false,
  }
}

/**
 * FHIR export of a record against a real Dexie database (fake-indexeddb): checks that the bundle
 * assembles the whole canonical record, the RBAC gate (`data:export`), audit logging, and that
 * exporting one record never pulls in another patient.
 */

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let dbName: string

const ctx: WriteContext = { siteId: 's', deviceId: 'd', userId: 'u', role: 'ItAdmin' }
const admin: FhirExportContext = {
  role: 'ItAdmin',
  permissionOverrides: null,
  actor: { siteId: 's', deviceId: 'd', userId: 'u', userName: 'Dr Sup', role: 'ItAdmin' },
  reason: 'test transfer to referral hospital',
}
const physician: FhirExportContext = {
  role: 'Physician',
  permissionOverrides: null,
  reason: 'should be refused by RBAC',
  actor: { siteId: 's', deviceId: 'd', userId: 'u2', userName: 'Sage-femme', role: 'Physician' },
}

beforeEach(async () => {
  dbName = `test-fhir-export-${dbCounter++}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
})
afterEach(async () => {
  __resetContentTrustForTests()
  db.close()
  await Dexie.delete(dbName)
})

/** Adds a coded diagnosis (PREECLAMPSIE → U98.1 in the mocked coding pack) to the patient's record. */
async function addDiagnosis(patient: Patient): Promise<void> {
  const enc = (await db.encounters.where('patientId').equals(patient.id).toArray())[0]
  await recordObservation(
    db,
    repos,
    {
      encounterId: enc.id,
      patientId: patient.id,
      pregnancyId: enc.pregnancyId,
      conceptCode: 'diagnostic-obstetrical',
      value: 'PREECLAMPSIE',
      effectiveDateTime: '2026-04-01T09:30:00.000Z',
    },
    ctx,
  )
}

async function seedDossier(family: string): Promise<Patient> {
  const patient = await repos.patients.create(
    {
      family,
      given: ['Awa'],
      gender: 'female',
      birthDate: '1996-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  const pregnancy = await openPregnancy(db, repos, patient.id, { lmp: '2026-01-01' }, ctx)
  const encounter = await startEncounter(
    db,
    repos,
    {
      patientId: patient.id,
      pregnancyId: pregnancy.id,
      typeCode: 'CPN1',
      typeLabel: '1re CPN',
      at: '2026-04-01T09:00:00.000Z',
      lmp: '2026-01-01',
    },
    ctx,
  )
  await recordObservation(
    db,
    repos,
    {
      encounterId: encounter.id,
      patientId: patient.id,
      pregnancyId: pregnancy.id,
      conceptCode: 'poids',
      value: 60,
      effectiveDateTime: '2026-04-01T09:00:00.000Z',
    },
    ctx,
  )
  return patient
}

describe('exportPatientFhir — complete record, RBAC, audit, isolation', () => {
  it('carries what the patient takes outside our prescriptions, opened from its seal', async () => {
    const patient = await seedDossier('Coulibaly')
    await recordMedicationStatement(
      db,
      repos,
      { patientId: patient.id, source: 'traditional', label: 'Tisane de kinkéliba' },
      { ...ctx, role: 'Physician' },
    )
    const result = await exportPatientFhir(db, repos, patient.id, admin)
    const statement = result.bundle.entry.find((e) => e.resource.resourceType === 'MedicationStatement')
    expect(statement?.resource).toMatchObject({
      status: 'active',
      medicationCodeableConcept: { text: 'Tisane de kinkéliba' },
      subject: { reference: `Patient/${patient.id}` },
    })
  })

  it('the administrator exports the complete canonical record (Patient + pregnancy + encounter + measurement)', async () => {
    const patient = await seedDossier('Traoré')
    const result = await exportPatientFhir(db, repos, patient.id, admin)

    expect(result.observationCount).toBe(1)
    expect(result.bundle.type).toBe('transaction')
    expect(result.bundle.entry.map((e) => e.resource.resourceType)).toEqual([
      'Patient',
      'EpisodeOfCare',
      'Encounter',
      'Observation',
    ])
    expect(result.bundle.meta.profile[0]).toMatch(/patient-record-bundle/)
    // The real clinical value is actually there (not just the count/type).
    const obs = result.bundle.entry.find((e) => e.resource.resourceType === 'Observation')!
    expect((obs.resource.valueQuantity as { value: number }).value).toBe(60)
  })

  it('projects the mother as a RelatedPerson (MTH) cross-referencing her own record', async () => {
    const mother = await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1990-05-02',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const child = await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Bébé'],
        gender: 'male',
        birthDate: '2026-02-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
        motherId: mother.id,
      },
      ctx,
    )

    const result = await exportPatientFhir(db, repos, child.id, admin)
    const rp = result.bundle.entry.find((e) => e.resource.resourceType === 'RelatedPerson')
    expect(rp).toBeDefined()
    const res = rp!.resource
    // Related to the child; relationship MTH under the HL7 v3 RoleCode system.
    expect(res.patient).toEqual({ reference: `Patient/${child.id}` })
    expect(res.relationship).toEqual([
      {
        coding: [
          {
            system: 'http://terminology.hl7.org/CodeSystem/v3-RoleCode',
            code: 'MTH',
            display: 'mother',
          },
        ],
      },
    ])
    // Reference-only: no mother demographics in the child's bundle.
    expect(res.name).toBeUndefined()
    expect(res.gender).toBeUndefined()
    expect(res.birthDate).toBeUndefined()
    expect(res.extension).toEqual([
      {
        url: EXTENSION.relatedPatient,
        valueReference: { reference: `Patient/${mother.id}` },
      },
    ])
  })

  it('a patient with no mother carries no RelatedPerson', async () => {
    const patient = await seedDossier('Konaté')
    const result = await exportPatientFhir(db, repos, patient.id, admin)
    expect(result.bundle.entry.some((e) => e.resource.resourceType === 'RelatedPerson')).toBe(false)
  })

  it('after the mother is merged away, the RelatedPerson points to the surviving record', async () => {
    const base = {
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female' as const,
      birthDate: '1990-05-02',
      birthDatePrecision: 'day' as const,
      birthDateEstimated: false,
    }
    const duplicateMother = await repos.patients.create(base, ctx)
    const child = await repos.patients.create(
      {
        ...base,
        given: ['Bébé'],
        gender: 'male',
        birthDate: '2026-02-01',
        motherId: duplicateMother.id,
      },
      ctx,
    )
    const survivor = await repos.patients.create(base, ctx)
    // Absorb the linked mother into the survivor — the child's motherId is not repointed.
    await mergePatients(db, repos, survivor.id, duplicateMother.id, ctx)

    const result = await exportPatientFhir(db, repos, child.id, admin)
    const rp = result.bundle.entry.find((e) => e.resource.resourceType === 'RelatedPerson')!
    expect(rp.resource.extension).toEqual([
      {
        url: EXTENSION.relatedPatient,
        valueReference: { reference: `Patient/${survivor.id}` },
      },
    ])
  })

  it('a CORRECTED observation: exports the NEW value, excludes the old one (del=1), with no dangling derivedFrom', async () => {
    const patient = await seedDossier('Keïta')
    const enc = (await db.encounters.toArray())[0]
    // saveObservation spots a different value → correction (new obs supersedes + old one del=1).
    await saveObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId: patient.id,
        conceptCode: 'poids',
        value: 63,
        effectiveDateTime: '2026-04-01T09:00:00.000Z',
      },
      ctx,
    )
    const result = await exportPatientFhir(db, repos, patient.id, admin)

    const obsEntries = result.bundle.entry.filter((e) => e.resource.resourceType === 'Observation')
    expect(result.observationCount).toBe(1) // the old one (del=1) is excluded — no voided value leaks out
    expect(obsEntries).toHaveLength(1)
    expect((obsEntries[0].resource.valueQuantity as { value: number }).value).toBe(63) // corrected value
    // derivedFrom dropped (its superseded target is absent from the snapshot) → self-consistent bundle.
    expect(obsEntries[0].resource.derivedFrom).toBeUndefined()
  })

  it('includes structured allergies in the FHIR bundle', async () => {
    const patient = await seedDossier('Coulibaly')
    await recordAllergy(
      db,
      repos,
      { patientId: patient.id, allergenCode: 'PENICILLINE', reaction: 'Urticaire' },
      ctx,
    )
    const result = await exportPatientFhir(db, repos, patient.id, admin)

    const allergyEntry = result.bundle.entry.find(
      (e) => e.resource.resourceType === 'AllergyIntolerance',
    )
    expect(allergyEntry).toBeDefined()
    expect(allergyEntry?.resource.code).toMatchObject({ text: 'Pénicilline' })
  })

  it('includes the allergy the identity form holds only as free text', async () => {
    const patient = await seedDossier('Coulibaly')
    const allergiesOf = async () => {
      const { bundle } = await exportPatientFhir(db, repos, patient.id, admin)
      return bundle.entry
        .map((e) => e.resource)
        .filter((r) => r.resourceType === 'AllergyIntolerance')
        .map((r) => [
          (r.code as { text: string }).text,
          (r.verificationStatus as { coding: { code: string }[] }).coding[0].code,
        ])
    }
    await repos.patients.update(patient.id, { allergiesSummary: 'Iode (malaise au scanner)' }, ctx)
    expect(await allergiesOf()).toEqual([['Iode (malaise au scanner)', 'unconfirmed']])

    // Once the list says the same, the list alone speaks.
    await recordAllergy(
      db,
      repos,
      {
        patientId: patient.id,
        allergenCode: 'AUTRE',
        customLabel: 'Iode',
        reaction: 'malaise au scanner',
      },
      ctx,
    )
    expect(await allergiesOf()).toEqual([['Iode', 'confirmed']])
  })

  it('exports a merged record whole: what was noted on the absorbed duplicate leaves too', async () => {
    const survivor = await seedDossier('Coulibaly')
    const duplicate = await seedDossier('Coulibaly')
    await recordAllergy(db, repos, { patientId: duplicate.id, allergenCode: 'LATEX' }, ctx)
    await mergePatients(db, repos, survivor.id, duplicate.id, ctx)

    const { bundle, observationCount } = await exportPatientFhir(db, repos, survivor.id, admin)
    const ofType = (type: string) => bundle.entry.filter((e) => e.resource.resourceType === type)
    expect(ofType('Patient').map((e) => e.resource.id)).toEqual([survivor.id])
    expect(ofType('Encounter')).toHaveLength(2)
    expect(observationCount).toBe(2)
    expect(ofType('AllergyIntolerance')).toHaveLength(1)
    // One patient in the bundle: nothing may still point at the duplicate, which is not in it.
    expect(JSON.stringify(bundle)).not.toContain(duplicate.id)
  })

  it('includes the append-only consent chain (grant then revoke) with provision.type', async () => {
    const patient = await seedDossier('Sangaré')
    await recordConsent(
      db,
      repos,
      { patientId: patient.id, purpose: 'research', decision: 'permit' },
      ctx,
    )
    await recordConsent(db, repos, { patientId: patient.id, purpose: 'research', decision: 'deny' }, ctx)
    const result = await exportPatientFhir(db, repos, patient.id, admin)

    const consentEntries = result.bundle.entry.filter((e) => e.resource.resourceType === 'Consent')
    expect(consentEntries).toHaveLength(2)
    const types = consentEntries.map((e) => (e.resource.provision as { type: string }).type)
    expect(types).toEqual(expect.arrayContaining(['permit', 'deny']))
    const revoke = consentEntries.find((e) => (e.resource.provision as { type: string }).type === 'deny')
    expect(revoke?.resource.sourceReference).toEqual({
      reference: `Consent/${consentEntries.find((e) => (e.resource.provision as { type: string }).type === 'permit')?.resource.id}`,
    })
  })

  it('records the export in the access log (action « export », target = the patient)', async () => {
    const patient = await seedDossier('Diallo')
    await exportPatientFhir(db, repos, patient.id, admin)

    const log = await listAccessLog(db, 100, repos.keyProvider)
    const exportEntry = log.find((e) => e.action === 'export' && e.targetId === patient.id)
    expect(exportEntry).toBeDefined()
    expect(exportEntry?.targetType).toBe('Patient')
    expect(exportEntry?.targetLabel).toBe(patient.readableId)
    expect(exportEntry?.reason).toBe('test transfer to referral hospital')
    // At rest the record is named by its id alone: neither the reason nor its number is in clear.
    const stored = JSON.stringify(await db.accessLog.toArray())
    expect(stored).toContain(patient.id)
    expect(stored).not.toContain('referral hospital')
    expect(patient.readableId).toBeTruthy()
    expect(stored).not.toContain(patient.readableId)
  })

  it('REFUSES an identifying export without a justification', async () => {
    const patient = await seedDossier('SansMotif')
    const { ExportReasonRequiredError } = await import('@/repo/exportReason')
    await expect(
      exportPatientFhir(db, repos, patient.id, { ...admin, reason: '   ' }),
    ).rejects.toBeInstanceOf(ExportReasonRequiredError)
  })

  it('REFUSES the export to a role without data:export (fail-fast, before any read) and logs NOTHING', async () => {
    const patient = await seedDossier('Konaté')
    await expect(exportPatientFhir(db, repos, patient.id, physician)).rejects.toBeInstanceOf(
      ForbiddenError,
    )
    const log = await listAccessLog(db, 100, repos.keyProvider)
    expect(log.some((e) => e.action === 'export')).toBe(false)
  })

  it('exports for someone whose role does not hold the right, once an exception grants it', async () => {
    const patient = await seedDossier('Konaté')
    const granted = { ...physician, permissionOverrides: { grant: ['data:export' as const] } }
    const result = await exportPatientFhir(db, repos, patient.id, granted)
    expect(result.patient.id).toBe(patient.id)
  })

  it('keeps a sensitive visit, and what was noted during it, from someone who may not open it', async () => {
    const patient = await seedDossier('Konaté')
    const [visit] = await db.encounters.where('patientId').equals(patient.id).toArray()
    const noted = { patientId: patient.id, encounterId: visit.id }
    await recordAllergy(db, repos, { ...noted, allergenCode: 'LATEX' }, ctx)
    await recordAllergy(db, repos, { patientId: patient.id, allergenCode: 'PENICILLINE' }, ctx)
    await recordMedicationStatement(
      db,
      repos,
      { ...noted, label: 'Tisane de kinkéliba', source: 'traditional' },
      ctx,
    )
    await markEncounterSensitive(db, repos, visit.id, true, ctx)

    const types = (bundle: { entry: { resource: { resourceType: string } }[] }) =>
      bundle.entry.map((e) => e.resource.resourceType)
    const whole = await exportPatientFhir(db, repos, patient.id, admin)
    expect(types(whole.bundle)).toEqual(expect.arrayContaining(['Encounter', 'Observation']))
    expect(JSON.stringify(whole.bundle)).toContain('kinkéliba')

    const withdrawn = {
      ...admin,
      permissionOverrides: { revoke: ['clinical:read:sensitive' as const] },
    }
    const { bundle, observationCount } = await exportPatientFhir(db, repos, patient.id, withdrawn)
    expect(types(bundle)).not.toContain('Encounter')
    expect(types(bundle)).not.toContain('Observation')
    expect(observationCount).toBe(0)
    const text = JSON.stringify(bundle)
    expect(text).not.toContain('kinkéliba')
    expect(text).not.toContain('Latex')
    expect(text).not.toContain(visit.id)
    expect(types(bundle).filter((t) => t === 'AllergyIntolerance')).toHaveLength(1)
  })

  it('fails cleanly when the record cannot be found', async () => {
    await expect(exportPatientFhir(db, repos, 'inexistant', admin)).rejects.toThrow(/Record not found/)
  })

  it('barrier 1.9: UNVALIDATED content (draft) → the ICD-10 code is withheld, the local code stays', async () => {
    const patient = await seedDossier('Barry')
    await addDiagnosis(patient)
    // Default = draft (no initContentTrust in this file) → barrier active.
    const result = await exportPatientFhir(db, repos, patient.id, admin)

    expect(result.diagnosisCodesWithheld).toBe(1) // a candidate diagnosis actually withheld
    const json = JSON.stringify(result.bundle)
    expect(json).not.toContain('U98.1') // diagnostic classification not released
    expect(json).toContain('PREECLAMPSIE') // …but the local code (care content) stays
  })

  it('barrier 1.9: validated content → the ICD-10 code is released (nothing withheld)', async () => {
    const patient = await seedDossier('Baldé')
    await addDiagnosis(patient)
    __setContentTrustForTests(approvedTrust())
    const result = await exportPatientFhir(db, repos, patient.id, admin)

    expect(result.diagnosisCodesWithheld).toBe(0)
    expect(JSON.stringify(result.bundle)).toContain('U98.1')
  })

  it('barrier 1.9: record with NO diagnosis → no withholding reported (no over-warning)', async () => {
    const patient = await seedDossier('Sow') // no diagnosis added
    // Content unvalidated (draft by default) but nothing to withhold.
    const result = await exportPatientFhir(db, repos, patient.id, admin)
    expect(result.diagnosisCodesWithheld).toBe(0)
  })

  it('includes signed reports and attachments as DocumentReference', async () => {
    const patient = await seedDossier('Cissé')
    const enc = (await db.encounters.where('patientId').equals(patient.id).toArray())[0]
    const draft = await createReportDraft(
      db,
      repos,
      { patientId: patient.id, encounterId: enc.id, title: 'CR consultation', narrative: 'RAS.' },
      ctx,
    )
    await finalizeReport(db, repos, draft.id, {}, ctx)
    const pdf = new TextEncoder().encode('%PDF-1.4 fake')
    await addAttachment(
      db,
      repos,
      {
        patientId: patient.id,
        encounterId: enc.id,
        contentType: 'application/pdf',
        fileName: 'labo.pdf',
        bytes: pdf.buffer.slice(0, pdf.byteLength),
      },
      ctx,
    )

    const result = await exportPatientFhir(db, repos, patient.id, admin)
    expect(result.reportCount).toBe(1)
    expect(result.documentCount).toBe(1)
    const docs = result.bundle.entry.filter((e) => e.resource.resourceType === 'DocumentReference')
    expect(docs).toHaveLength(2)
    // The signed report carries docStatus=final + the standard authenticator field (signature).
    const cr = docs.find((e) => e.resource.docStatus === 'final')!
    expect(cr.resource.authenticator).toBeDefined()
    // The attachment is a metadata-only DocumentReference: not a single byte embedded in the bundle.
    expect(JSON.stringify(result.bundle)).not.toContain('%PDF-1.4')
  })

  it('ISOLATION: exporting one record never sucks in another patient', async () => {
    const a = await seedDossier('Sangaré')
    const b = await seedDossier('Coulibaly') // second record, must not show up
    const result = await exportPatientFhir(db, repos, a.id, admin)

    // Independent proof (not leaning on buildPatientBundle throwing): exact length, a single
    // Patient = A, every resource pointing at A, and no trace of B's identifier.
    expect(result.bundle.entry).toHaveLength(4) // Patient + pregnancy + encounter + measurement for A
    const patientEntries = result.bundle.entry.filter((e) => e.resource.resourceType === 'Patient')
    expect(patientEntries.map((e) => e.resource.id)).toEqual([a.id])
    const refs = JSON.stringify(result.bundle)
    expect(refs).toContain(`Patient/${a.id}`)
    expect(refs).not.toContain(b.id)
    expect(result.observationCount).toBe(1)
  })
})

describe('exportPatientFhir — filled forms cross the boundary (#24)', () => {
  it('projects a Questionnaire + a QuestionnaireResponse embedding the FROZEN snapshot, with the answered value', async () => {
    const patient = await seedDossier('Traoré')
    // `pregnancyId` is a clearKey, readable off the raw row (like `addDiagnosis` above).
    const enc = (await db.encounters.where('patientId').equals(patient.id).toArray())[0]
    // Freeze the definition, then file a completed response against it. The `answers`
    // payload is sealed by the repository — the export must re-open it to project the values.
    await ensureFormDefinitionSnapshot(db, repos, CPN_FORM, ctx)
    await repos.formResponses.create(
      {
        patientId: patient.id,
        encounterId: enc.id,
        pregnancyId: enc.pregnancyId,
        formCode: CPN_FORM.code,
        formVersion: CPN_FORM.version,
        status: 'completed',
        answers: { poids: 60, 'conclusion-notes': 'RAS' },
      },
      ctx,
    )

    const result = await exportPatientFhir(db, repos, patient.id, admin)
    expect(result.formResponseCount).toBe(1)

    const questionnaire = result.bundle.entry.find((e) => e.resource.resourceType === 'Questionnaire')
    expect(questionnaire?.resource.id).toBe('cpn-0.6.0-draft')

    const qr = result.bundle.entry.find((e) => e.resource.resourceType === 'QuestionnaireResponse')
    expect(qr).toBeDefined()
    // The frozen definition snapshot travels with the response (version + full definition).
    const contained = qr!.resource.contained as { resourceType: string; version: string }[]
    expect(contained[0].resourceType).toBe('Questionnaire')
    expect(contained[0].version).toBe('0.6.0-draft')
    // The answered value survived sealing + hydration + projection (not a skeleton response).
    const items = qr!.resource.item as {
      linkId: string
      answer: { valueQuantity?: { value: number } }[]
    }[]
    const poids = items.find((i) => i.linkId === 'poids')!
    expect(poids.answer[0].valueQuantity?.value).toBe(60)
  })

  it('a record with no filled form carries no Questionnaire and reports formResponseCount 0', async () => {
    const patient = await seedDossier('Koné')
    const result = await exportPatientFhir(db, repos, patient.id, admin)
    expect(result.formResponseCount).toBe(0)
    expect(result.bundle.entry.some((e) => e.resource.resourceType === 'Questionnaire')).toBe(false)
    expect(result.bundle.entry.some((e) => e.resource.resourceType === 'QuestionnaireResponse')).toBe(
      false,
    )
  })
})

describe('exportPatientFhir — the delivery act crosses the boundary (#328)', () => {
  it('projects a completed Delivery as a Procedure carrying its SEALED mode, timing and complications', async () => {
    const patient = await seedDossier('Traoré')
    const enc = (await db.encounters.where('patientId').equals(patient.id).toArray())[0]
    const labour = await openLabor(
      db,
      repos,
      {
        patientId: patient.id,
        pregnancyId: enc.pregnancyId,
        encounterId: enc.id,
        laborOnsetAt: '2026-04-01T02:00:00.000Z',
        attendantId: 'midwife-1',
      },
      ctx,
    )
    await completeDelivery(
      db,
      repos,
      labour.id,
      {
        deliveredAt: '2026-04-01T09:30:00.000Z',
        deliveryMode: 'VOIE_HAUTE',
        births: [{ order: 1, outcome: 'live-birth', sex: 'female', birthWeightGrams: 3200 }],
        complications: ['Hémorragie de la délivrance'],
      },
      ctx,
    )

    const result = await exportPatientFhir(db, repos, patient.id, admin)
    const proc = result.bundle.entry.find((e) => e.resource.id === labour.id)?.resource
    expect(proc?.resourceType).toBe('Procedure')
    expect(proc?.subject).toMatchObject({ reference: `Patient/${patient.id}` })
    expect(proc?.encounter).toMatchObject({ reference: `Encounter/${enc.id}` })
    // `deliveryMode`, `laborOnsetAt` and `complications` are sealed on the entity. Reading them back
    // in the bundle proves the export went through the repository, not merely that a row exists.
    const code = proc?.code as { coding: { code?: string; display?: string }[] }
    expect(code.coding[0]).toMatchObject({ code: 'VOIE_HAUTE', display: 'Césarienne' })
    expect(proc?.performedPeriod).toEqual({
      start: '2026-04-01T02:00:00.000Z',
      end: '2026-04-01T09:30:00.000Z',
    })
    expect(proc?.complication).toEqual([{ text: 'Hémorragie de la délivrance' }])
  })
})
