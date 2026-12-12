import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { recordConsent } from './consent'
import { recordAllergy } from './allergies'
import { exportResearchCohort, VaultLockedError, type ExportContext } from './researchExport'
import { listAccessLog } from './accessLog'
import { conceptToCodeable } from '@/clinical/registry'
import {
  __resetContentTrustForTests,
  __setContentTrustForTests,
  type ContentTrustResult,
} from '@/clinical/contentTrust'
import { ForbiddenError } from '@kenelafia/api-contract'
import { derivePseudonymKey, generateDek, importDek } from '@/core/keyvault'
import type { Draft, WriteContext } from './repository'
import type { Patient } from '@kenelafia/domain/entities'

// An operator's coding pack with a made-up code from U90–U99 (assigned to no diagnosis).
vi.mock('@/clinical/coding-pack.json', () => ({
  default: {
    format: 'kenelafia-coding-pack',
    v: 1,
    icd10: { 'VS_DIAGNOSTIC_OBSTETRICAL/PREECLAMPSIE': 'U98.1' },
  },
}))

/** Simulates an approved clinical content pack (barrier 1.9 lifted) — codes get disclosed. */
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

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let pseudonymKey: CryptoKey
const ctx: WriteContext = { siteId: 's', deviceId: 'd', userId: 'u', role: 'ItAdmin' }
const NOW = new Date('2026-07-06T00:00:00.000Z')

const actor = { siteId: 's', deviceId: 'd', userId: 'u', userName: 'Dr Sup', role: 'ItAdmin' }
function adminCtx(): ExportContext {
  return { role: 'ItAdmin', permissionOverrides: null, actor, pseudonymKey }
}

const TEST_GOVERNANCE = {
  protocolRef: 'TEST-PROTOCOL-2026',
  forbiddenUsesAcknowledged: true as const,
}

beforeEach(async () => {
  dbName = `test-export-${dbCounter++}`
  db = openDb(dbName)
  // One session DEK feeds both the repositories and the pseudonym key, as it does at runtime:
  // without it every record reads back in the clear and this suite cannot see a sealed field.
  const dek = generateDek()
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(dek))
  repos = makeRepositories(db, kp)
  pseudonymKey = await derivePseudonymKey(dek)
  // By default these tests exercise approved content: they check the export/de-identification
  // machinery when coded diagnoses are disclosed. Withholding under "draft" (barrier 1.9) has its own block.
  __setContentTrustForTests(approvedTrust())
})
afterEach(async () => {
  __resetContentTrustForTests()
  db.close()
  await Dexie.delete(dbName)
})

interface Ident {
  family: string
  given: string
  phone: string
  nina: string
  village: string
}
function draft(id: Ident, birthDate: string, region: string): Draft<Patient, never> {
  return {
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

// 5 patients in the same quasi-identifier class (age 30-34, female, Sikasso) → they survive k=5.
const IDENTS: Ident[] = [
  { family: 'Traoré', given: 'Awa', phone: '00010101', nina: 'NINA-1001', village: 'Kléla' },
  { family: 'Diallo', given: 'Aïssata', phone: '00020202', nina: 'NINA-1002', village: 'Zégoua' },
  { family: 'Konaté', given: 'Fatoumata', phone: '00030303', nina: 'NINA-1003', village: 'Niéna' },
  { family: 'Sangaré', given: 'Mariam', phone: '00040404', nina: 'NINA-1004', village: 'Kadiolo' },
  {
    family: 'Coulibaly',
    given: 'Kadiatou',
    phone: '00050505',
    nina: 'NINA-1005',
    village: 'Fourou',
  },
]

async function seedConsentingCohort(): Promise<Patient[]> {
  const created: Patient[] = []
  for (const id of IDENTS) {
    const p = await repos.patients.create(draft(id, '1996-01-01', 'Sikasso'), ctx) // aged 30 at NOW
    await recordConsent(db, repos, { patientId: p.id, purpose: 'research', decision: 'permit' }, ctx)
    created.push(p)
  }
  // A coded diagnosis on the first patient → must come out as its codes (local, and U98.1 from the
  // coding pack), never her identity.
  await repos.observations.create(
    {
      patientId: created[0].id,
      encounterId: 'enc-1',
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

describe('cohort export — ABSOLUTE RULE: no identifying data in the output', () => {
  it('the output (CSV + FHIR) contains NO identifier, only pseudonyms + codes', async () => {
    const patients = await seedConsentingCohort()
    const result = await exportResearchCohort(db, repos, {}, adminCtx(), {
      ...TEST_GOVERNANCE,
      k: 5,
      now: NOW,
    })

    expect(result.included).toBe(5)
    expect(result.suppressed).toBe(0)

    const output = result.csv + '\n' + JSON.stringify(result.fhirBundle)

    // Blocklist derived from the real patient data: none of it may appear.
    const forbidden: string[] = []
    for (const p of patients) {
      forbidden.push(
        p.id, // internal DB key (linkage) — replaced by the pseudonym
        p.readableId,
        p.family,
        ...p.given,
        p.birthDate, // exact date (only the age band goes out)
        p.phone!,
        p.identifiers![0].value,
        p.village!,
      )
    }
    for (const token of forbidden) {
      expect(output, `identifier leaked: ${token}`).not.toContain(token)
    }

    // What does have to come out, on the other hand: the pseudonyms and the coded diagnosis.
    expect(output).toContain('PSN-')
    expect(output).toContain('PREECLAMPSIE')
    expect(output).toContain('U98.1')
    // As many distinct pseudonyms as there are included patients.
    const pseudos = new Set(result.fhirBundle.entry.map((e) => e.resource.id).filter(Boolean))
    expect(pseudos.size).toBe(5)
  })

  it('audit: the export is traced (action export, target research-cohort, non-identifying label)', async () => {
    await seedConsentingCohort()
    await exportResearchCohort(db, repos, {}, adminCtx(), { ...TEST_GOVERNANCE, k: 5, now: NOW })
    const log = await listAccessLog(db, 100, repos.keyProvider)
    const entry = log.find((e) => e.action === 'export')
    expect(entry).toBeDefined()
    expect(entry!.targetType).toBe('research-cohort')
    expect(entry!.targetLabel).toMatch(/^n=5,/) // counts only, no identity
    expect(entry!.reason).toBe('protocol=TEST-PROTOCOL-2026;study=—;forbiddenUsesAck=1')
  })

  it('refuses export without protocol reference or forbidden-uses acknowledgement', async () => {
    await seedConsentingCohort()
    const { ProtocolRefRequiredError, ForbiddenUsesAckRequiredError } =
      await import('@kenelafia/domain/researchWarehouse')
    await expect(
      exportResearchCohort(db, repos, {}, adminCtx(), {
        protocolRef: '',
        forbiddenUsesAcknowledged: true,
        k: 5,
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(ProtocolRefRequiredError)
    await expect(
      exportResearchCohort(db, repos, {}, adminCtx(), {
        protocolRef: 'OK-PROTOCOL',
        forbiddenUsesAcknowledged: false,
        k: 5,
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(ForbiddenUsesAckRequiredError)
  })

  it('carries coded allergies + medical history, with no leak of the free-text narrative', async () => {
    const patients = await seedConsentingCohort()
    await recordAllergy(
      db,
      repos,
      {
        patientId: patients[0].id,
        allergenCode: 'PENICILLINE',
        reaction: 'choc anaphylactique — narratif à ne jamais diffuser',
      },
      ctx,
    )
    await repos.observations.create(
      {
        patientId: patients[0].id,
        encounterId: 'enc-atcd',
        code: conceptToCodeable('atcd-familiaux-codes'),
        conceptCode: 'atcd-familiaux-codes',
        valueType: 'code',
        value: ['DIABETE_FAM'],
        status: 'final',
        effectiveDateTime: '2026-06-01',
      },
      ctx,
    )
    const result = await exportResearchCohort(db, repos, {}, adminCtx(), {
      ...TEST_GOVERNANCE,
      k: 5,
      now: NOW,
    })
    const output = result.csv + '\n' + JSON.stringify(result.fhirBundle)
    expect(output).toContain('PENICILLINE') // allergen code (source vocabulary)
    expect(output).toContain('DIABETE_FAM') // coded family history
    expect(output, 'free-text narrative is PHI').not.toContain('anaphylactique')
  })
})

describe('cohort export — guardrails', () => {
  it('k-anonymity: a class that is too small is suppressed', async () => {
    await seedConsentingCohort() // 5 in Sikasso
    // A 6th isolated patient (different region) → class of 1 < 5 → suppressed.
    const lone = await repos.patients.create(
      draft(
        { family: 'Keïta', given: 'Nana', phone: '00060606', nina: 'NINA-9', village: 'X' },
        '1996-01-01',
        'Riverville',
      ),
      ctx,
    )
    await recordConsent(db, repos, { patientId: lone.id, purpose: 'research', decision: 'permit' }, ctx)

    const result = await exportResearchCohort(db, repos, {}, adminCtx(), {
      ...TEST_GOVERNANCE,
      k: 5,
      now: NOW,
    })
    expect(result.included).toBe(5) // Sikasso only
    expect(result.suppressed).toBe(1) // the isolated patient
    expect(result.csv).not.toContain('Riverville')
  })

  it('strict opt-in: a patient without consent is not exported', async () => {
    const p = await repos.patients.create(draft(IDENTS[0], '1996-01-01', 'Sikasso'), ctx)
    // no consent
    const result = await exportResearchCohort(db, repos, {}, adminCtx(), {
      ...TEST_GOVERNANCE,
      k: 1,
      now: NOW,
    })
    expect(result.included).toBe(0)
    expect(result.csv).not.toContain(p.family)
  })

  it('RBAC: a physician cannot export (hard refusal)', async () => {
    await seedConsentingCohort()
    const physicianCtx: ExportContext = {
      role: 'Physician',
      permissionOverrides: null,
      actor,
      pseudonymKey,
    }
    await expect(
      exportResearchCohort(db, repos, {}, physicianCtx, { ...TEST_GOVERNANCE, k: 5, now: NOW }),
    ).rejects.toBeInstanceOf(ForbiddenError)
  })

  it('vault locked: without the pseudonymisation key, the export is refused', async () => {
    await seedConsentingCohort()
    const noKey: ExportContext = { role: 'ItAdmin', permissionOverrides: null, actor }
    await expect(
      exportResearchCohort(db, repos, {}, noKey, { ...TEST_GOVERNANCE, k: 5, now: NOW }),
    ).rejects.toBeInstanceOf(VaultLockedError)
  })
})

describe('cohort export — barrier 1.9: unapproved diagnoses are WITHHELD', () => {
  it('UNAPPROVED content (draft): no ICD-10 code goes out; the rest of the export is intact', async () => {
    await seedConsentingCohort() // contains a PREECLAMPSIE diagnosis → U98.1 in the coding pack
    __resetContentTrustForTests() // back to draft (unapproved content) — barrier active

    const result = await exportResearchCohort(db, repos, {}, adminCtx(), {
      ...TEST_GOVERNANCE,
      k: 5,
      now: NOW,
    })

    expect(result.diagnosisCodesWithheld).toBe(1) // the PREECLAMPSIE diagnosis really was withheld
    expect(result.included).toBe(5) // the patients still come out…
    const output = result.csv + '\n' + JSON.stringify(result.fhirBundle)
    expect(output).not.toContain('U98.1') // …but no candidate ICD-10 code is disclosed
    // The diagnosis itself still leaves under its local code, like allergens and history.
    const conditions = result.fhirBundle.entry.filter((e) => e.resource.resourceType === 'Condition')
    expect(JSON.stringify(conditions)).toContain('PREECLAMPSIE')
  })

  it('draft: allergens/history (LOCAL source codes) are still disclosed — the barrier is ICD-10 only', async () => {
    const patients = await seedConsentingCohort()
    await recordAllergy(db, repos, { patientId: patients[0].id, allergenCode: 'PENICILLINE' }, ctx)
    await repos.observations.create(
      {
        patientId: patients[0].id,
        encounterId: 'enc-atcd',
        code: conceptToCodeable('atcd-familiaux-codes'),
        conceptCode: 'atcd-familiaux-codes',
        valueType: 'code',
        value: ['DIABETE_FAM'],
        status: 'final',
        effectiveDateTime: '2026-06-01',
      },
      ctx,
    )
    __resetContentTrustForTests() // draft: the ICD-10 barrier is active

    const result = await exportResearchCohort(db, repos, {}, adminCtx(), {
      ...TEST_GOVERNANCE,
      k: 5,
      now: NOW,
    })
    const output = result.csv + '\n' + JSON.stringify(result.fhirBundle)
    expect(output).not.toContain('U98.1') // candidate ICD-10 code: withheld
    expect(output).toContain('PENICILLINE') // allergen (local source code): disclosed
    expect(output).toContain('DIABETE_FAM') // history item (local source code): disclosed
  })

  it('approved content: the ICD-10 codes are disclosed (barrier lifted, nothing withheld)', async () => {
    await seedConsentingCohort()
    __setContentTrustForTests(approvedTrust())

    const result = await exportResearchCohort(db, repos, {}, adminCtx(), {
      ...TEST_GOVERNANCE,
      k: 5,
      now: NOW,
    })

    expect(result.diagnosisCodesWithheld).toBe(0)
    expect(result.csv + JSON.stringify(result.fhirBundle)).toContain('U98.1')
  })

  it('audit: the label traces the COUNT of withheld diagnoses', async () => {
    await seedConsentingCohort()
    __resetContentTrustForTests()
    await exportResearchCohort(db, repos, {}, adminCtx(), { ...TEST_GOVERNANCE, k: 5, now: NOW })
    const log = await listAccessLog(db, 100, repos.keyProvider)
    const entry = log.find((e) => e.action === 'export' && e.targetType === 'research-cohort')
    expect(entry!.targetLabel).toContain('dx_kept=1')
  })
})
