import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { DEFAULT_K } from '@/reports/researchExport'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { recordConsent } from './consent'
import { recordAllergy } from './allergies'
import { prescribe, cancelPrescription, revisePrescription } from './prescriptions'
import { recordProcedure } from './procedures'
import { openLabor, completeDelivery } from './deliveries'
import { recordPartogramEntry } from './partogram'
import { recordCondition } from './conditions'
import { exportOmopCdm, type OmopExportContext } from './omopExport'
import { readZipEntries } from '@kenelafia/omop-cdm/archive'
import { VaultLockedError } from './researchExport'
import {
  __resetContentTrustForTests,
  __setContentTrustForTests,
  type ContentTrustResult,
} from '@/clinical/contentTrust'
import { listAccessLog } from './accessLog'
import { conceptToCodeable } from '@/clinical/registry'
import { encounterTypeConcept } from './clinical'
import { ForbiddenError } from '@kenelafia/api-contract'
import { deriveEventDateShiftDays, derivePseudonymKey, importDek } from '@/core/keyvault'
import type { Draft, WriteContext } from './repository'
import type { Patient } from '@kenelafia/domain/entities'

// An operator's coding pack with made-up codes from U90–U99 (assigned to no diagnosis). Diagnoses it
// does not name leave under their local code alone.
vi.mock('@/clinical/coding-pack.json', () => ({
  default: {
    format: 'kenelafia-coding-pack',
    v: 1,
    icd10: {
      'VS_DIAGNOSTIC_OBSTETRICAL/PREECLAMPSIE': 'U98.1',
      'VS_DIAGNOSTIC_GENERAL/HTA-ESSENTIELLE': 'U99.0',
    },
  },
}))

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let pseudonymKey: CryptoKey
const ctx: WriteContext = { siteId: 's', deviceId: 'd', userId: 'u', role: 'ItAdmin' }
const NOW = new Date('2026-07-11T00:00:00.000Z')
const actor = { siteId: 's', deviceId: 'd', userId: 'u', userName: 'Dr Sup', role: 'ItAdmin' }
const TEST_GOVERNANCE = {
  protocolRef: 'TEST-PROTOCOL-2026',
  forbiddenUsesAcknowledged: true as const,
}
const supCtx = (): OmopExportContext => ({
  role: 'ItAdmin',
  permissionOverrides: null,
  actor,
  pseudonymKey,
})

function approvedTrust(): ContentTrustResult {
  return {
    state: 'verified-approved',
    status: {
      status: 'clinician-approved',
      approvedBy: 'Dr Test',
      country: 'ML',
      approvedAt: '2026-01-01',
      contentVersion: 'test',
    },
    integrityFailure: false,
  }
}

beforeEach(async () => {
  dbName = `test-omop-${dbCounter++}`
  db = openDb(dbName)
  // One session DEK feeds both the repositories and the pseudonym key, as it does at runtime.
  //
  // Fixed, not generateDek(): the date-shift is HMAC(pseudonymKey, patientId), so a fixed key
  // plus fixed ids (see IDENTS) makes every shift a constant. With random values the
  // `not.toContain('2026-06-01')` oracle would be probabilistic — a seeded event landing exactly
  // `shift` days after another could put the banned literal back into the output by coincidence.
  const dek = new Uint8Array(32).fill(11)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(dek))
  repos = makeRepositories(db, kp)
  pseudonymKey = await derivePseudonymKey(dek)
  __setContentTrustForTests(approvedTrust())
})
afterEach(async () => {
  __resetContentTrustForTests()
  db.close()
  await Dexie.delete(dbName)
})

interface Ident {
  id: string
  family: string
  given: string
  phone: string
  nina: string
  village: string
}
// Fixed ids on purpose: together with the fixed DEK above they freeze each patient's secret
// date-shift, which is what makes the raw-date leak oracles deterministic (see beforeEach).
const IDENTS: Ident[] = [
  {
    id: '00000000-0000-4000-8000-00000000e001',
    family: 'Traoré',
    given: 'Awa',
    phone: '00010101',
    nina: 'NINA-1001',
    village: 'Kléla',
  },
  {
    id: '00000000-0000-4000-8000-00000000e002',
    family: 'Diallo',
    given: 'Aïssata',
    phone: '00020202',
    nina: 'NINA-1002',
    village: 'Zégoua',
  },
  {
    id: '00000000-0000-4000-8000-00000000e003',
    family: 'Konaté',
    given: 'Fatoumata',
    phone: '00030303',
    nina: 'NINA-1003',
    village: 'Niéna',
  },
]

function draft(id: Ident, birthDate: string, region: string): Draft<Patient, never> {
  return {
    id: id.id,
    family: id.family,
    given: [id.given],
    gender: 'female',
    birthDate,
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    phone: id.phone,
    identifiers: [{ system: 'nina', value: id.nina }],
    village: id.village,
    region,
  } as Draft<Patient, never>
}

/**
 * A real encounter for the first patient, so `visit_occurrence` isn't empty — an empty table
 * would let the anti-leak assertions below pass without checking anything.
 */
let seededEncounterId = ''

async function seedConsentingCohort(): Promise<Patient[]> {
  const created: Patient[] = []
  for (const id of IDENTS) {
    const p = await repos.patients.create(draft(id, '1996-01-01', 'Sikasso'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'research', decision: 'permit' }, ctx)
    created.push(p)
  }

  const encounter = await repos.encounters.create(
    {
      patientId: created[0].id,
      // Encounter types live in their own code system — `encounterTypeConcept`, as production
      // does it — not in the clinical concept registry.
      type: encounterTypeConcept('consultation', 'Consultation'),
      status: 'finished',
      periodStart: '2026-06-01T09:00:00.000Z',
      periodEnd: '2026-06-03T09:00:00.000Z',
    } as never,
    ctx,
  )
  seededEncounterId = encounter.id

  // One performed act on the first patient: it must reach the warehouse.
  await recordProcedure(
    db,
    repos,
    {
      patientId: created[0].id,
      code: 'ACT-CESARIENNE',
      encounterId: encounter.id,
      performedAt: '2026-06-02T04:30:00.000Z',
    },
    ctx,
  )

  // A dated observation on the first patient → yields an observation_period.
  await repos.observations.create(
    {
      patientId: created[0].id,
      encounterId: encounter.id,
      code: conceptToCodeable('diagnostic-obstetrical'),
      conceptCode: 'diagnostic-obstetrical',
      valueType: 'code',
      value: 'PREECLAMPSIE',
      status: 'final',
      effectiveDateTime: '2026-06-01',
    },
    ctx,
  )
  return created
}

/**
 * These suites pass `minCohortSize: 1` deliberately: the fixtures hold three people, below the
 * product floor of `DEFAULT_K`, because they test export mechanics, not the disclosure policy. The
 * floor itself is exercised in "refuses a cohort too small to hide anyone" below.
 */
describe('OMOP export — ABSOLUTE RULE: no identifying data ever leaves', () => {
  it('the OMOP CSVs carry only pseudonyms + codes, never identity', async () => {
    const patients = await seedConsentingCohort()
    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })

    expect(res.persons).toBe(3)
    expect(res.violations).toEqual([]) // conformant by design

    const output = res.files.map((f) => f.content).join('\n')
    const forbidden: string[] = []
    for (const p of patients) {
      forbidden.push(
        p.id,
        p.readableId,
        p.family,
        ...p.given,
        p.birthDate,
        p.phone!,
        p.identifiers![0].value,
        p.village!,
      )
    }
    for (const token of forbidden) {
      expect(output, `identifier leaked: ${token}`).not.toContain(token)
    }

    // The visit exists in the output — without which the next three assertions would prove
    // nothing: an empty table leaks no identifier.
    const visitFile = res.files.find((f) => f.filename === 'visit_occurrence.csv')
    expect(visitFile, 'aucun fichier visit_occurrence').toBeDefined()
    expect(visitFile!.content.trim().split('\n').length, 'visit_occurrence sans ligne').toBeGreaterThan(
      1,
    )

    // The encounter UUID is a direct join key back to the source database; it must not appear in
    // `visit_source_value` of a de-identified export.
    expect(output, 'UUID de consultation fuité').not.toContain(seededEncounterId)
    // The exact event date must not survive (secret shift of ≥ 1 day into the past); deterministic
    // only because key and ids are fixed (see beforeEach).
    expect(output, 'exact date leaked').not.toContain('2026-06-01')
    // The derivation contract behind that guarantee: the per-patient shift is never 0 — a 0 would
    // make projectEventDate publish raw dates while the export still claims de-identification.
    for (const p of patients) {
      expect(await deriveEventDateShiftDays(pseudonymKey, p.id)).toBeGreaterThanOrEqual(1)
    }
    // …but a (shifted) observation period must exist for the first patient.
    expect(output).toMatch(/202\d-\d\d-\d\d/) // shifted dates, present
    expect(output).toContain('PSN-') // the pseudonyms themselves must come through
  })

  it('produces a ZIP archive (step 5) with a manifest and 9 CSVs', async () => {
    await seedConsentingCohort()
    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    expect(res.archive.filename).toBe('kenelafia-omop-cdm-2026-07-11.zip')
    expect(res.archive.manifest.conformance.conformant).toBe(true)
    const entries = readZipEntries(res.archive.bytes)
    expect(entries['MANIFEST.json']).toBeDefined()
    expect(Object.keys(entries).filter((k) => k.endsWith('.csv'))).toHaveLength(9)
  })

  it('produces the 9 CDM tables (measurement, observation, drug_exposure, procedure_occurrence included)', async () => {
    await seedConsentingCohort()
    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    const names = res.files.map((f) => f.filename).sort()
    expect(names).toEqual([
      'cdm_source.csv',
      'condition_occurrence.csv',
      'drug_exposure.csv',
      'measurement.csv',
      'observation.csv',
      'observation_period.csv',
      'person.csv',
      'procedure_occurrence.csv',
      'visit_occurrence.csv',
    ])
    // The table is not merely present, it is fed: a declared-but-always-empty table would read as
    // "procedures are exported" while exporting nothing at all.
    expect(res.tableCounts.procedure_occurrence).toBe(1)
    expect(res.tableCounts.cdm_source).toBe(1)
    expect(res.tableCounts.person).toBe(3)
    expect(res.tableCounts.observation_period).toBe(1)
    expect(res.tableCounts.condition_occurrence).toBe(1)
    // Non-zero: an empty visit_occurrence table would make the anti-leak assertions above
    // meaningless (nothing to inspect).
    expect(res.tableCounts.visit_occurrence).toBe(1)
    expect(res.tableCounts.measurement).toBe(0)
    expect(res.tableCounts.observation).toBe(0)
    expect(res.tableCounts.drug_exposure).toBe(0)
    const condCsv = res.files.find((f) => f.filename === 'condition_occurrence.csv')!.content
    expect(condCsv).toContain('U98.1')
    expect(condCsv, 'exact date must not be published').not.toContain('2026-06-01')
  })

  it('structured allergy → OMOP observation "ALLERGY|<code>", with no narrative leak', async () => {
    const patients = await seedConsentingCohort()
    await recordAllergy(
      db,
      repos,
      {
        patientId: patients[0].id,
        allergenCode: 'PENICILLINE',
        criticality: 'high',
        reaction: 'choc anaphylactique — Mme Traoré du village de Kati',
        onsetDate: '2025-03-15',
      },
      ctx,
    )
    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    expect(res.tableCounts.observation).toBeGreaterThanOrEqual(1)
    const obsCsv = res.files.find((f) => f.filename === 'observation.csv')!.content
    // The allergen code (controlled vocabulary) goes out; the free-text narrative never does.
    expect(obsCsv).toContain('ALLERGY|PENICILLINE')
    expect(obsCsv, 'free-text narrative is PHI').not.toContain('anaphylactique')
    expect(obsCsv, 'PHI').not.toContain('Kati')
    // Exact onset date not disclosed (secret shift applied).
    expect(obsCsv, 'exact date must not be published').not.toContain('2025-03-15')
  })

  it('measurement: a vital sign (weight) is exported with its LOINC code', async () => {
    const p = await repos.patients.create(draft(IDENTS[0], '1996-01-01', 'Sikasso'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'research', decision: 'permit' }, ctx)
    await repos.observations.create(
      {
        patientId: p.id,
        encounterId: 'enc-vitals',
        code: conceptToCodeable('poids'),
        conceptCode: 'poids',
        valueType: 'quantity',
        value: 62,
        unitCode: 'kg',
        status: 'final',
        effectiveDateTime: '2026-06-01',
      },
      ctx,
    )
    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    expect(res.tableCounts.measurement).toBe(1)
    const measCsv = res.files.find((f) => f.filename === 'measurement.csv')!.content
    expect(measCsv).toContain('29463-7')
    expect(measCsv).toContain('62')
    expect(measCsv, 'exact date must not be published').not.toContain('2026-06-01')
    // A LOINC-coded vital is counted as standard-mappable by the coverage metric.
    expect(res.codingCoverage.byTable.measurement).toMatchObject({ standardCoded: 1, ratio: 1 })
  })

  it('drug_exposure: a prescription becomes an exposure, without its free-text posology', async () => {
    const p = await repos.patients.create(draft(IDENTS[0], '1996-01-01', 'Sikasso'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'research', decision: 'permit' }, ctx)
    await prescribe(
      db,
      repos,
      {
        patientId: p.id,
        prescribedAt: '2026-06-01T09:00:00.000Z',
        lines: [
          {
            code: 'ACT-AL',
            label: 'Artéméther + Luméfantrine 20/120 mg',
            dosage: '4 comprimés matin et soir — Mme Traoré, village de Kati',
            route: 'oral',
            durationDays: 3,
            quantity: 24,
          },
        ],
      },
      ctx,
    )

    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    expect(res.tableCounts.drug_exposure).toBe(1)
    const drugCsv = res.files.find((f) => f.filename === 'drug_exposure.csv')!.content
    expect(drugCsv, 'local code of artemether/lumefantrine').toContain('DRUG|ACT-AL')
    // route_source_value is the local route code. SNOMED CT ids are not in the export.
    expect(drugCsv, 'local oral route').toContain('oral')
    expect(drugCsv, 'no SNOMED CT oral route').not.toContain('26643006')
    expect(drugCsv, 'days_supply').toContain('3')
    // §5 — the posology is free text and may carry anything, exactly as shown here.
    expect(drugCsv, 'PHI').not.toContain('Traoré')
    expect(drugCsv, 'PHI').not.toContain('Kati')
    expect(drugCsv, 'exact date must not be published').not.toContain('2026-06-01')
  })

  it('drug_exposure: a cancelled prescription is not an exposure', async () => {
    const p = await repos.patients.create(draft(IDENTS[1], '1990-02-02', 'Ségou'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'research', decision: 'permit' }, ctx)
    const pres = await prescribe(
      db,
      repos,
      {
        patientId: p.id,
        prescribedAt: '2026-06-01T09:00:00.000Z',
        lines: [{ code: 'AMOX-500', label: 'Amoxicilline 500 mg', dosage: '1 g × 3/j' }],
      },
      ctx,
    )
    await cancelPrescription(db, repos, pres.id, ctx, 'erreur de saisie')
    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    expect(res.tableCounts.drug_exposure).toBe(0)
  })

  it('drug_exposure: a prescription a revision replaced is not a second exposure', async () => {
    const p = await repos.patients.create(draft(IDENTS[1], '1990-02-02', 'Ségou'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'research', decision: 'permit' }, ctx)
    const original = await prescribe(
      db,
      repos,
      {
        patientId: p.id,
        prescribedAt: '2026-06-01T09:00:00.000Z',
        lines: [{ code: 'AMOX-500', label: 'Amoxicilline 500 mg', dosage: '1 g × 3/j' }],
      },
      ctx,
    )
    await revisePrescription(
      db,
      repos,
      original.id,
      {
        patientId: p.id,
        prescribedAt: '2026-06-02T09:00:00.000Z',
        lines: [{ code: 'AMOX-500', label: 'Amoxicilline 500 mg', dosage: '1 g × 2/j' }],
      },
      ctx,
    )
    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    expect(res.tableCounts.drug_exposure).toBe(1)
  })

  it('in-labor partogram: no visit, measurement or observation while labour is open', async () => {
    const p = await repos.patients.create(draft(IDENTS[0], '1996-01-01', 'Sikasso'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'research', decision: 'permit' }, ctx)
    const labour = await openLabor(
      db,
      repos,
      { patientId: p.id, laborOnsetAt: '2026-06-01T02:00:00.000Z' },
      ctx,
    )
    await recordPartogramEntry(
      db,
      repos,
      {
        deliveryId: labour.id,
        effectiveDateTime: '2026-06-01T03:00:00.000Z',
        values: [{ conceptCode: 'dilatation-cervicale', value: 5 }],
      },
      ctx,
    )
    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    const joined = res.files.map((f) => f.content).join('\n')
    expect(joined).not.toContain('dilatation-cervicale')
    expect(res.tableCounts.visit_occurrence).toBe(0)
    expect(res.tableCounts.measurement).toBe(0)
  })

  it('procedure_occurrence: a completed Delivery leaves as DELIVERY|<mode>', async () => {
    const p = await repos.patients.create(draft(IDENTS[0], '1996-01-01', 'Sikasso'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'research', decision: 'permit' }, ctx)
    const labour = await openLabor(
      db,
      repos,
      {
        patientId: p.id,
        laborOnsetAt: '2026-06-01T02:00:00.000Z',
        attendantId: 'midwife-1',
      },
      ctx,
    )
    // Still in labour — not an occurrence yet.
    const mid = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    expect(mid.files.find((f) => f.filename === 'procedure_occurrence.csv')!.content).not.toContain(
      'DELIVERY',
    )

    await completeDelivery(
      db,
      repos,
      labour.id,
      {
        deliveredAt: '2026-06-01T09:30:00.000Z',
        deliveryMode: 'VOIE_HAUTE',
        births: [{ order: 1, outcome: 'live-birth', sex: 'female', birthWeightGrams: 3200 }],
        complications: ['Hémorragie de la délivrance'],
      },
      ctx,
    )

    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    const procCsv = res.files.find((f) => f.filename === 'procedure_occurrence.csv')!.content
    expect(procCsv).toContain('DELIVERY|VOIE_HAUTE')
    expect(procCsv).toContain('obstetric')
    // §5 / §7: free text and newborn vitals must not ride the occurrence.
    expect(procCsv).not.toContain('Hémorragie')
    expect(procCsv).not.toContain('3200')
  })

  it('visit_occurrence: Encounter + diagnosis on the same visit', async () => {
    const p = await repos.patients.create(draft(IDENTS[0], '1996-01-01', 'Sikasso'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'research', decision: 'permit' }, ctx)
    const enc = await repos.encounters.create(
      {
        patientId: p.id,
        // `CPN1` is a visit schedule entry (`SCHEDULE_FANC4`), never a clinical concept.
        type: encounterTypeConcept('CPN1', '1re CPN'),
        status: 'finished',
        periodStart: '2026-06-01T08:00:00.000Z',
        periodEnd: '2026-06-01T10:00:00.000Z',
      },
      ctx,
    )
    await repos.observations.create(
      {
        patientId: p.id,
        encounterId: enc.id,
        code: conceptToCodeable('diagnostic-obstetrical'),
        conceptCode: 'diagnostic-obstetrical',
        valueType: 'code',
        value: 'PREECLAMPSIE',
        status: 'final',
        effectiveDateTime: '2026-06-01',
      },
      ctx,
    )
    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    expect(res.persons).toBe(1)
    expect(res.tableCounts.visit_occurrence).toBe(1)
    const condCsv = res.files.find((f) => f.filename === 'condition_occurrence.csv')!.content
    const dataLine = condCsv.trim().split('\n')[1]
    expect(dataLine?.split(',')[11]).toBe('1')
  })

  it('audit: the export is logged, with a non-nominative label (counts only)', async () => {
    await seedConsentingCohort()
    await exportOmopCdm(db, repos, {}, supCtx(), { ...TEST_GOVERNANCE, now: NOW, minCohortSize: 1 })
    const entry = (await listAccessLog(db, 100, repos.keyProvider)).find((e) => e.action === 'export')
    expect(entry).toBeDefined()
    expect(entry!.targetType).toBe('research-omop-cdm')
    expect(entry!.targetLabel).toMatch(/^person=3, visits=/)
  })
})

describe('OMOP export — minimum cohort size (DPIA R7)', () => {
  /**
   * Pins the floor from `exportOmopCdm`: a cohort smaller than `DEFAULT_K` (unless raised) is
   * refused, not merely flagged.
   */
  it('refuses a cohort too small to hide anyone, and says how small', async () => {
    await seedConsentingCohort()
    await expect(
      exportOmopCdm(db, repos, {}, supCtx(), { ...TEST_GOVERNANCE, now: NOW }),
    ).rejects.toMatchObject({
      code: 'COHORT_TOO_SMALL',
      size: 3,
      minimum: DEFAULT_K,
    })
  })

  it('applies a stricter floor when a study asks for one', async () => {
    await seedConsentingCohort()
    await expect(
      exportOmopCdm(db, repos, {}, supCtx(), { ...TEST_GOVERNANCE, now: NOW, minCohortSize: 4 }),
    ).rejects.toThrow(/cohort holds 3 people/)
  })

  it('lets an EMPTY cohort through — it discloses nobody', async () => {
    // Nothing seeded: an empty cohort must pass, not be mistaken for "too small".
    const res = await exportOmopCdm(db, repos, {}, supCtx(), { ...TEST_GOVERNANCE, now: NOW })
    expect(res.tableCounts.person).toBe(0)
  })
})

describe('OMOP export — guardrails', () => {
  it('strict opt-in: without consent, a patient is not exported', async () => {
    const p = await repos.patients.create(draft(IDENTS[0], '1996-01-01', 'Sikasso'), ctx)
    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    expect(res.persons).toBe(0)
    expect(res.files.map((f) => f.content).join('\n')).not.toContain(p.family)
  })

  it('RBAC: a physician cannot export (hard refusal)', async () => {
    await seedConsentingCohort()
    const physician: OmopExportContext = {
      role: 'Physician',
      permissionOverrides: null,
      actor,
      pseudonymKey,
    }
    await expect(
      exportOmopCdm(db, repos, {}, physician, { ...TEST_GOVERNANCE, now: NOW, minCohortSize: 1 }),
    ).rejects.toBeInstanceOf(ForbiddenError)
  })

  it('locked vault: without the pseudonymization key, the export is refused', async () => {
    await seedConsentingCohort()
    const noKey: OmopExportContext = { role: 'ItAdmin', permissionOverrides: null, actor }
    await expect(
      exportOmopCdm(db, repos, {}, noKey, { ...TEST_GOVERNANCE, now: NOW, minCohortSize: 1 }),
    ).rejects.toBeInstanceOf(VaultLockedError)
  })

  it('the "real dates" mode stays closed until the legal review is done', async () => {
    await seedConsentingCohort()
    await expect(
      exportOmopCdm(db, repos, {}, supCtx(), { ...TEST_GOVERNANCE, now: NOW, policy: 'real' }),
    ).rejects.toThrow(/real-date export disabled/)
  })

  it('barrier 1.9: without clinical validation, the ICD-10 code is withheld and counted, the local code leaves', async () => {
    __resetContentTrustForTests()
    await seedConsentingCohort()
    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    expect(res.tableCounts.condition_occurrence).toBe(1)
    expect(res.diagnosisCodesWithheld).toBe(1)
    const condCsv = res.files.find((f) => f.filename === 'condition_occurrence.csv')!.content
    expect(condCsv).toContain('DX|PREECLAMPSIE')
    expect(condCsv).not.toContain('U98.1')
  })

  it('condition_occurrence: a diagnosis the coding pack does not name leaves under its local code', async () => {
    __setContentTrustForTests(approvedTrust())
    const p = await repos.patients.create(draft(IDENTS[0], '1996-01-01', 'Sikasso'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'research', decision: 'permit' }, ctx)
    await recordCondition(
      db,
      repos,
      { patientId: p.id, conceptCode: 'diagnostic-general', code: 'ASTHME', onsetDate: '2024-01-15' },
      ctx,
    )
    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    expect(res.tableCounts.condition_occurrence).toBe(1)
    expect(res.diagnosisCodesWithheld).toBe(0)
    const condCsv = res.files.find((f) => f.filename === 'condition_occurrence.csv')!.content
    expect(condCsv).toContain('DX|ASTHME')
  })

  it('condition_occurrence: a curated problem list Condition leaves with its ICD-10', async () => {
    __setContentTrustForTests(approvedTrust())
    const p = await repos.patients.create(draft(IDENTS[0], '1996-01-01', 'Sikasso'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'research', decision: 'permit' }, ctx)
    await recordCondition(
      db,
      repos,
      {
        patientId: p.id,
        conceptCode: 'diagnostic-general',
        code: 'HTA-ESSENTIELLE',
        onsetDate: '2024-01-15',
      },
      ctx,
    )

    const res = await exportOmopCdm(db, repos, {}, supCtx(), {
      ...TEST_GOVERNANCE,
      now: NOW,
      minCohortSize: 1,
    })
    const condCsv = res.files.find((f) => f.filename === 'condition_occurrence.csv')!.content
    expect(condCsv).toContain('U99.0')
    expect(condCsv).toContain('HTA-ESSENTIELLE')
    expect(condCsv).not.toContain('Hypertension')
  })
})
