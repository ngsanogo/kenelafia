import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { recordConsent } from './consent'
import { recordAllergy } from './allergies'
import { previewCohort } from './cohort'
import { loadPatientBundles, projectCohortSubject } from './researchData'
import { conceptToCodeable } from '@/clinical/registry'
import type { Draft, WriteContext } from './repository'
import type { Patient } from '@kenelafia/domain/entities'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
const ctx: WriteContext = { siteId: 's', deviceId: 'd', userId: 'u', role: 'ItAdmin' }
const NOW = new Date('2026-07-06T00:00:00.000Z')

beforeEach(async () => {
  dbName = `test-cohort-${dbCounter++}`
  db = openDb(dbName)
  // Repositories built WITH a DEK — as in production.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

function patientDraft(family: string, birthDate: string): Draft<Patient, never> {
  return {
    family,
    given: ['Test'],
    gender: 'female',
    birthDate,
    birthDatePrecision: 'day',
    birthDateEstimated: false,
  } as Draft<Patient, never>
}

async function addDiagnosis(patientId: string, code: string, conceptCode = 'diagnostic-obstetrical') {
  await repos.observations.create(
    {
      patientId,
      encounterId: `enc-${patientId}`,
      code: conceptToCodeable(conceptCode),
      conceptCode,
      valueType: 'code',
      value: code,
      status: 'final',
      effectiveDateTime: '2026-06-01',
    },
    ctx,
  )
}

describe('cohort preview (repository) — counts crossed with consent', () => {
  it('crosses the age criterion with research consent (strict opt-in)', async () => {
    const a = await repos.patients.create(patientDraft('Traoré', '2000-01-01'), ctx) // 26 years old
    const b = await repos.patients.create(patientDraft('Diallo', '2005-01-01'), ctx) // 21 years old
    await repos.patients.create(patientDraft('Konaté', '2015-01-01'), ctx) // 11 years old (out of age range)
    await recordConsent(db, repos, { patientId: a.id, purpose: 'research', decision: 'permit' }, ctx)
    await recordConsent(db, repos, { patientId: b.id, purpose: 'research', decision: 'deny' }, ctx)

    const preview = await previewCohort(db, repos, { ageMin: 18 }, { now: NOW })
    expect(preview.matching).toBe(2) // a + b (adults)
    expect(preview.eligible).toBe(1) // a only (b declined)
    expect(preview.excludedNoConsent).toBe(1) // b
  })

  it('selects by coded diagnosis (local answer code)', async () => {
    const a = await repos.patients.create(patientDraft('Traoré', '2000-01-01'), ctx)
    const b = await repos.patients.create(patientDraft('Diallo', '1998-01-01'), ctx)
    await addDiagnosis(a.id, 'PREECLAMPSIE')
    await addDiagnosis(b.id, 'ANEMIE-GROSSESSE')
    await recordConsent(db, repos, { patientId: a.id, purpose: 'research', decision: 'permit' }, ctx)
    await recordConsent(db, repos, { patientId: b.id, purpose: 'research', decision: 'permit' }, ctx)

    const preclampsie = await previewCohort(
      db,
      repos,
      { diagnosisCodes: ['PREECLAMPSIE'] },
      { now: NOW },
    )
    expect(preclampsie.matching).toBe(1)
    expect(preclampsie.eligible).toBe(1)

    const both = await previewCohort(
      db,
      repos,
      { diagnosisCodes: ['PREECLAMPSIE', 'ANEMIE-GROSSESSE'] },
      { now: NOW },
    )
    expect(both.matching).toBe(2)
  })

  it('selects by general diagnosis (general practice)', async () => {
    const a = await repos.patients.create(patientDraft('Cissé', '2000-01-01'), ctx)
    const b = await repos.patients.create(patientDraft('Keita', '1998-01-01'), ctx)
    await addDiagnosis(a.id, 'PALUDISME', 'diagnostic-general')
    await addDiagnosis(b.id, 'DIABETE-TYPE-2', 'diagnostic-general')
    await recordConsent(db, repos, { patientId: a.id, purpose: 'research', decision: 'permit' }, ctx)
    await recordConsent(db, repos, { patientId: b.id, purpose: 'research', decision: 'permit' }, ctx)

    const palu = await previewCohort(db, repos, { diagnosisCodes: ['PALUDISME'] }, { now: NOW })
    expect(palu.matching).toBe(1)
    expect(palu.eligible).toBe(1)

    const chronic = await previewCohort(
      db,
      repos,
      { diagnosisCodes: ['PALUDISME', 'DIABETE-TYPE-2'] },
      { now: NOW },
    )
    expect(chronic.matching).toBe(2)
  })

  it('selects by ALLERGEN (allergy not refuted)', async () => {
    const a = await repos.patients.create(patientDraft('Traoré', '2000-01-01'), ctx)
    const b = await repos.patients.create(patientDraft('Diallo', '1998-01-01'), ctx)
    await recordAllergy(db, repos, { patientId: a.id, allergenCode: 'PENICILLINE' }, ctx)
    await recordAllergy(db, repos, { patientId: b.id, allergenCode: 'ARACHIDE' }, ctx)
    // REFUTED allergy (clinically ruled out) → does not count towards the cohort.
    await recordAllergy(
      db,
      repos,
      { patientId: b.id, allergenCode: 'PENICILLINE', verificationStatus: 'refuted' },
      ctx,
    )
    await recordConsent(db, repos, { patientId: a.id, purpose: 'research', decision: 'permit' }, ctx)
    await recordConsent(db, repos, { patientId: b.id, purpose: 'research', decision: 'permit' }, ctx)

    const pen = await previewCohort(db, repos, { allergenCodes: ['PENICILLINE'] }, { now: NOW })
    expect(pen.matching).toBe(1) // a only (b's allergy is refuted)
    expect(pen.eligible).toBe(1)
  })

  it('selects by coded MEDICAL HISTORY (multi-select, namespaced code)', async () => {
    const a = await repos.patients.create(patientDraft('Cissé', '2000-01-01'), ctx)
    const b = await repos.patients.create(patientDraft('Keita', '1998-01-01'), ctx)
    await repos.observations.create(
      {
        patientId: a.id,
        encounterId: `enc-${a.id}`,
        code: conceptToCodeable('atcd-familiaux-codes'),
        conceptCode: 'atcd-familiaux-codes',
        valueType: 'code',
        value: ['DIABETE_FAM', 'HTA_FAM'],
        status: 'final',
        effectiveDateTime: '2026-06-01',
      },
      ctx,
    )
    await repos.observations.create(
      {
        patientId: b.id,
        encounterId: `enc-${b.id}`,
        code: conceptToCodeable('atcd-medicaux-codes'),
        conceptCode: 'atcd-medicaux-codes',
        valueType: 'code',
        value: ['DIABETE'], // PERSONAL diabetes: a code distinct from DIABETE_FAM
        status: 'final',
        effectiveDateTime: '2026-06-01',
      },
      ctx,
    )
    await recordConsent(db, repos, { patientId: a.id, purpose: 'research', decision: 'permit' }, ctx)
    await recordConsent(db, repos, { patientId: b.id, purpose: 'research', decision: 'permit' }, ctx)

    const fam = await previewCohort(db, repos, { historyCodes: ['DIABETE_FAM'] }, { now: NOW })
    expect(fam.matching).toBe(1) // a only (b has personal diabetes, a different code)
    const perso = await previewCohort(db, repos, { historyCodes: ['DIABETE'] }, { now: NOW })
    expect(perso.matching).toBe(1) // b only
  })

  it('filters by pregnancy status', async () => {
    const a = await repos.patients.create(patientDraft('Traoré', '2000-01-01'), ctx)
    await repos.pregnancies.create({ patientId: a.id, status: 'ongoing' }, ctx)
    await recordConsent(db, repos, { patientId: a.id, purpose: 'research', decision: 'permit' }, ctx)

    expect((await previewCohort(db, repos, { pregnancyStatus: 'ongoing' }, { now: NOW })).matching).toBe(
      1,
    )
    expect(
      (await previewCohort(db, repos, { pregnancyStatus: 'completed' }, { now: NOW })).matching,
    ).toBe(0)
  })

  it('per-STUDY consent: the studyId filter changes eligibility', async () => {
    const a = await repos.patients.create(patientDraft('Traoré', '2000-01-01'), ctx)
    await recordConsent(db, repos, { patientId: a.id, purpose: 'research', decision: 'permit' }, ctx)
    await recordConsent(
      db,
      repos,
      { patientId: a.id, purpose: 'research', decision: 'deny', studyId: 'ETUDE-X' },
      ctx,
    )
    // General: consent ⇒ exportable.
    expect((await previewCohort(db, repos, { ageMin: 18 }, { now: NOW })).eligible).toBe(1)
    // Study X: targeted refusal ⇒ excluded.
    expect(
      (await previewCohort(db, repos, { ageMin: 18 }, { now: NOW, studyId: 'ETUDE-X' })).eligible,
    ).toBe(0)
  })
})

describe('loadPatientBundles — the bundle carries the DEMOGRAPHICS, through the seal', () => {
  /**
   * Pins that `loadPatientBundles` reads through the repository, not `db.patients` directly:
   * `gender`, `birthDate` and `region` live only in the sealed envelope, so a direct read would
   * silently drop demographics from cohort selection and research exports.
   */
  it('gender, birthDate and consent make it through the encryption', async () => {
    const p = await repos.patients.create(patientDraft('Konaté', '1990-01-01'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'research', decision: 'permit' }, ctx)

    // Ground truth: none of this is in plaintext at rest — the sealing is real.
    const raw = await db.patients.get(p.id)
    expect(raw?.enc).toBeDefined()
    expect(raw?.gender).toBeUndefined()
    expect(raw?.birthDate).toBeUndefined()

    const bundles = await loadPatientBundles(db, repos)
    const b = bundles.find((x) => x.patient.id === p.id)
    expect(b).toBeDefined()
    expect(b!.patient.gender).toBe('female')
    expect(b!.patient.birthDate).toBe('1990-01-01')

    // `decision` is sealed too: a value that came back undefined would be neither permit nor deny,
    // dropping the patient from every export — safe, but silently empty.
    expect(b!.consents[0]?.decision).toBe('permit')
  })

  it('the cohort subject derives a real AGE and eligibility from it — not undefined', async () => {
    const p = await repos.patients.create(patientDraft('Diallo', '1990-01-01'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'research', decision: 'permit' }, ctx)

    const bundles = await loadPatientBundles(db, repos)
    const b = bundles.find((x) => x.patient.id === p.id)!
    const subject = projectCohortSubject(b, NOW)

    // This is what `researchExport.ts` (`if (!subject.researchEligible) continue`) and the OMOP
    // export consume; without demographics, age would be `null` and eligibility always false.
    expect(subject.ageYears).toBe(36)
    expect(subject.gender).toBe('female')
    expect(subject.researchEligible).toBe(true)
  })
})
