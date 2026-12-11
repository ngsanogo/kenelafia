import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { ForbiddenError } from '@kenelafia/api-contract'
import {
  recordCondition,
  resolveCondition,
  reactivateCondition,
  markConditionEnteredInError,
  listPatientConditions,
  isActiveCondition,
  UnknownDiagnosisCodeError,
} from './conditions'
import { listPatientProblems, listActiveProblems } from './patientProblems'
import { diagnosisConceptCodes, getConcept, getValueSet } from '@/clinical/registry'

let db: KenelafiaDB
let repos: Repositories
let counter = 0
let patientId: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

/**
 * A real (concept, code) pair taken from the registry rather than hard-coded.
 *
 * Hard-coding one would tie these tests to a catalogue that is explicitly draft and expected to
 * change: the day a code is renamed, the suite would fail for a reason that has nothing to do
 * with the lifecycle logic under test.
 */
function anyDiagnosis(index = 0): { conceptCode: string; code: string } {
  for (const conceptCode of diagnosisConceptCodes()) {
    const answerSet = getConcept(conceptCode)?.answerSet
    if (!answerSet) continue
    const answers = getValueSet(answerSet)?.answers ?? []
    if (answers.length > index) return { conceptCode, code: answers[index].code }
  }
  throw new Error('no diagnosis concept with answers in the registry')
}

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Problèmes',
    codePrefix: 'PRB',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

beforeEach(async () => {
  db = openDb(`test-conditions-${counter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite()
  const p = await repos.patients.create(
    {
      family: 'Cissé',
      given: ['Oumou'],
      gender: 'female',
      birthDate: '1980-06-15',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})
afterEach(async () => {
  await db.delete()
})

describe('recordCondition', () => {
  it('freezes the label from the registry and starts active', async () => {
    const dx = anyDiagnosis()
    const c = await recordCondition(db, repos, { patientId, ...dx }, ctx)
    expect(c.clinicalStatus).toBe('active')
    expect(c.label.length).toBeGreaterThan(0)
    expect(c.label).not.toBe(c.code)
    expect(isActiveCondition(c)).toBe(true)
  })

  it('seals the diagnosis code and label at rest', async () => {
    const dx = anyDiagnosis()
    const c = await recordCondition(db, repos, { patientId, ...dx }, ctx)
    const raw = await db.conditions.get(c.id)
    expect(raw?.enc, 'the row must carry an encrypted envelope').toBeTruthy()
    expect(raw?.code, 'the diagnosis code must NOT be in cleartext').toBeUndefined()
    expect(raw?.label, 'the label must NOT be in cleartext').toBeUndefined()
    // Only the lifecycle index stays readable.
    expect(raw?.clinicalStatus).toBe('active')
    expect(raw?.patientId).toBe(patientId)
  })

  it('REFUSES a code the registry does not know', async () => {
    await expect(
      recordCondition(
        db,
        repos,
        { patientId, conceptCode: anyDiagnosis().conceptCode, code: 'CODE-INVENTE' },
        ctx,
      ),
    ).rejects.toBeInstanceOf(UnknownDiagnosisCodeError)
    expect(await db.conditions.count()).toBe(0)
  })

  it('refuses a caller without clinical:write', async () => {
    const cashier: WriteContext = { ...ctx, userId: 'cash-1', role: 'Cashier' }
    await expect(
      recordCondition(db, repos, { patientId, ...anyDiagnosis() }, cashier),
    ).rejects.toBeInstanceOf(ForbiddenError)
  })
})

describe('lifecycle', () => {
  it('resolves with a date, and stops counting as active', async () => {
    const c = await recordCondition(db, repos, { patientId, ...anyDiagnosis() }, ctx)
    const resolved = await resolveCondition(db, repos, c.id, ctx, '2026-07-01')
    expect(resolved.clinicalStatus).toBe('resolved')
    expect(resolved.abatementDate).toBe('2026-07-01')
    expect(isActiveCondition(resolved)).toBe(false)
  })

  it('defaults the resolution date rather than leaving it empty', async () => {
    // "Resolved, we do not know when" is almost never true, and an empty date makes every duration
    // computation silently skip the row instead of counting it.
    const c = await recordCondition(db, repos, { patientId, ...anyDiagnosis() }, ctx)
    const resolved = await resolveCondition(db, repos, c.id, ctx)
    expect(resolved.abatementDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('CLEARS the resolution date on reactivation', async () => {
    // The trap this guards: `undefined` in a patch is a silent no-op (`stripProtected` drops it), so
    // a naive reactivation leaves a resolved-on date sitting on an active problem.
    const c = await recordCondition(db, repos, { patientId, ...anyDiagnosis() }, ctx)
    await resolveCondition(db, repos, c.id, ctx, '2026-07-01')
    const back = await reactivateCondition(db, repos, c.id, ctx)
    expect(back.clinicalStatus).toBe('recurrence')
    expect(back.abatementDate === '' || back.abatementDate == null).toBe(true)
    expect(isActiveCondition(back)).toBe(true)
  })

  it('an entered-in-error problem is no longer active', async () => {
    const c = await recordCondition(db, repos, { patientId, ...anyDiagnosis() }, ctx)
    const errored = await markConditionEnteredInError(db, repos, c.id, ctx)
    expect(isActiveCondition(errored)).toBe(false)
  })

  it('keeps onset distinct from the date it was recorded', async () => {
    // A diabetes diagnosed today may have begun years ago; treating the two as one makes every
    // duration statistic wrong.
    const c = await recordCondition(
      db,
      repos,
      { patientId, ...anyDiagnosis(), onsetDate: '2019-03-01', recordedAt: '2026-07-22T09:00:00.000Z' },
      ctx,
    )
    expect(c.onsetDate).toBe('2019-03-01')
    expect(c.recordedAt.slice(0, 10)).toBe('2026-07-22')
  })
})

describe('union with the observation projection', () => {
  it('a curated problem with no recorded diagnosis still appears on the list', async () => {
    // A comorbidity carried in from elsewhere was never the reason for a visit here, so the
    // projection cannot know it. That is precisely the gap this entity fills.
    const dx = anyDiagnosis()
    await recordCondition(db, repos, { patientId, ...dx, onsetDate: '2020-01-01' }, ctx)

    const problems = await listPatientProblems(db, repos, patientId)
    const found = problems.find((p) => p.code === dx.code)
    expect(found).toBeDefined()
    expect(found?.clinicalStatus).toBe('active')
    expect(found?.onsetDate).toBe('2020-01-01')
    // Never recorded at a visit, so the projection contributed no occurrence.
    expect(found?.count).toBe(0)
  })

  it('listActiveProblems shows ONLY curated problems, never bare projections', async () => {
    // "Recorded at three visits" is not an assertion that the patient still has it. Presenting a
    // projection as an active problem would be the software making a claim nobody made.
    const dx = anyDiagnosis()
    const c = await recordCondition(db, repos, { patientId, ...dx }, ctx)

    const active = await listActiveProblems(db, repos, patientId)
    expect(active.map((p) => p.conditionId)).toEqual([c.id])

    await resolveCondition(db, repos, c.id, ctx)
    expect(await listActiveProblems(db, repos, patientId)).toEqual([])
  })

  it('an entered-in-error condition drops out of the union entirely', async () => {
    const dx = anyDiagnosis()
    const c = await recordCondition(db, repos, { patientId, ...dx }, ctx)
    await markConditionEnteredInError(db, repos, c.id, ctx)

    const problems = await listPatientProblems(db, repos, patientId)
    expect(problems.find((p) => p.code === dx.code)).toBeUndefined()
  })

  it('carries the curated lifecycle onto the row, without losing the projection fields', async () => {
    const dx = anyDiagnosis()
    const c = await recordCondition(db, repos, { patientId, ...dx, isPrimary: true }, ctx)

    const problems = await listPatientProblems(db, repos, patientId)
    const row = problems.find((p) => p.code === dx.code)
    expect(row?.conditionId).toBe(c.id)
    expect(row?.isPrimary).toBe(true)
    // The projection's own fields survive alongside the curation.
    expect(row?.label).toBe(c.label)
    expect(row?.firstSeen).toBeTruthy()
  })
})

describe('listPatientConditions', () => {
  it('returns the curated list most recently recorded first', async () => {
    const a = await recordCondition(
      db,
      repos,
      { patientId, ...anyDiagnosis(0), recordedAt: '2026-01-01T00:00:00.000Z' },
      ctx,
    )
    const b = await recordCondition(
      db,
      repos,
      { patientId, ...anyDiagnosis(1), recordedAt: '2026-07-01T00:00:00.000Z' },
      ctx,
    )
    expect((await listPatientConditions(db, repos, patientId)).map((c) => c.id)).toEqual([b.id, a.id])
  })
})
