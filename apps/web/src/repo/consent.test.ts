/**
 * Runs SEALED, under a session DEK, not `makeRepositories(db)` with no key: unsealed, every field
 * reads back off the raw row and the suite stays green no matter what.
 *
 * `decision` is sealed, so a raw read sees neither permit nor deny — fail-safe (no refusal is ever
 * exported) but also invisible (no patient is ever eligible either), which can mask a real bug as
 * inert. `recordConsent` looks up prior consent through the repository, never raw rows, so the
 * `supersedes` chain of a revocation is picked on decrypted dates.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import {
  recordConsent,
  listPatientConsents,
  patientsExcludedFromQualityReporting,
  summarizeResearchConsent,
} from './consent'
import {
  latestConsentPerPurpose,
  effectiveDecision,
  effectiveResearchDecision,
  isEligibleForResearch,
} from '@kenelafia/domain/consent'
import { mergePatients } from './patients'
import type { Draft, WriteContext } from './repository'
import type { Patient } from '@kenelafia/domain/entities'

function patientDraft(family: string): Draft<Patient, never> {
  return {
    family,
    given: ['Test'],
    gender: 'female',
    birthDate: '1994-05-02',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
  } as Draft<Patient, never>
}

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let dbName: string
const ctx: WriteContext = { siteId: 'site-1', deviceId: 'dev-1', userId: 'u-1', role: 'ItAdmin' }

beforeEach(async () => {
  dbName = `test-consent-${dbCounter++}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('consent repository (append-only)', () => {
  it('records a grant then a revocation without overwriting the history', async () => {
    const grant = await recordConsent(
      db,
      repos,
      { patientId: 'p-1', purpose: 'research', decision: 'permit' },
      ctx,
    )
    const revoke = await recordConsent(
      db,
      repos,
      { patientId: 'p-1', purpose: 'research', decision: 'deny' },
      ctx,
    )

    const all = await listPatientConsents(db, repos, 'p-1')
    expect(all).toHaveLength(2) // history preserved
    expect(revoke.supersedes).toBe(grant.id) // chaining
    expect(effectiveDecision(all, 'research')).toBe('deny')

    // append-only: no in-place edit is possible
    await expect(repos.consents.update(grant.id, { decision: 'deny' }, ctx)).rejects.toThrow(
      /append-only/,
    )
  })

  it('the latest decision per purpose is the effective one', async () => {
    await recordConsent(db, repos, { patientId: 'p-2', purpose: 'quality', decision: 'permit' }, ctx)
    await recordConsent(db, repos, { patientId: 'p-2', purpose: 'research', decision: 'permit' }, ctx)
    await recordConsent(db, repos, { patientId: 'p-2', purpose: 'research', decision: 'deny' }, ctx)

    const map = latestConsentPerPurpose(await listPatientConsents(db, repos, 'p-2'))
    expect(map.get('quality')?.decision).toBe('permit')
    expect(map.get('research')?.decision).toBe('deny')
    expect(map.has('data-sharing')).toBe(false)
  })

  it('every write emits a change-log entry (clinical category)', async () => {
    await recordConsent(db, repos, { patientId: 'p-3', purpose: 'care', decision: 'permit' }, ctx)
    const log = await db.changeLog.where('entityType').equals('Consent').toArray()
    expect(log).toHaveLength(1)
    expect(log[0].category).toBe('clinical')
  })
})

describe('consent repository — per-study research consent (§5.5)', () => {
  it('a STUDY-level decision does not replace the general research consent', async () => {
    const general = await recordConsent(
      db,
      repos,
      { patientId: 'p-x', purpose: 'research', decision: 'permit' },
      ctx,
    )
    const studyDeny = await recordConsent(
      db,
      repos,
      { patientId: 'p-x', purpose: 'research', decision: 'deny', studyId: 'ETUDE-X' },
      ctx,
    )
    // The study refusal does NOT chain onto the general grant (independent tracks).
    expect(studyDeny.supersedes).toBeUndefined()
    const all = await listPatientConsents(db, repos, 'p-x')
    expect(all).toHaveLength(2)
    expect(effectiveResearchDecision(all)).toBe('permit') // general consent intact
    expect(effectiveResearchDecision(all, 'ETUDE-X')).toBe('deny') // targeted refusal
    expect(isEligibleForResearch(all, 'ETUDE-Y')).toBe(true) // Y falls back to the general consent
    expect(general.id).not.toBe(studyDeny.id)
  })

  it('revoking a study consent chains WITHIN that study', async () => {
    const s1 = await recordConsent(
      db,
      repos,
      { patientId: 'p-y', purpose: 'research', decision: 'permit', studyId: 'X' },
      ctx,
    )
    const s2 = await recordConsent(
      db,
      repos,
      { patientId: 'p-y', purpose: 'research', decision: 'deny', studyId: 'X' },
      ctx,
    )
    expect(s2.supersedes).toBe(s1.id)
    expect(effectiveResearchDecision(await listPatientConsents(db, repos, 'p-y'), 'X')).toBe('deny')
  })

  it('summarizeResearchConsent: aggregate counts (strict opt-in), with the patient denominator', async () => {
    await repos.patients.create(patientDraft('Traoré'), ctx)
    await repos.patients.create(patientDraft('Diallo'), ctx)
    await repos.patients.create(patientDraft('Konaté'), ctx)
    await recordConsent(db, repos, { patientId: 'pat-a', purpose: 'research', decision: 'permit' }, ctx)
    await recordConsent(db, repos, { patientId: 'pat-b', purpose: 'research', decision: 'deny' }, ctx)
    await recordConsent(db, repos, { patientId: 'pat-c', purpose: 'quality', decision: 'permit' }, ctx)

    const sum = await summarizeResearchConsent(db, repos)
    expect(sum.eligible).toBe(1) // pat-a
    expect(sum.denied).toBe(1) // pat-b
    expect(sum.patientsTotal).toBe(3) // denominator = active records
    expect(sum.studyId).toBeUndefined()
  })
})

/**
 * Merge is non-destructive (`patients.ts`): the loser's rows keep their own `patientId`, so every
 * patient-scoped read must union over `mergedAliasIds` or silently drop one side's data.
 *
 * Consent is the worst field to drop this way: a refused patient would come back as "never asked",
 * and `effectiveResearchDecision` treats absence as not-eligible — safe-but-invisible in one
 * direction, destructive in the other, on the survivor's record that the whole establishment reads.
 */
describe('consent survives a record merge', () => {
  it('keeps the decisions taken under the record that was merged away', async () => {
    const primary = await repos.patients.create(patientDraft('Diarra'), ctx)
    const secondary = await repos.patients.create(patientDraft('Diarra'), ctx)

    // The refusal was recorded on the duplicate — the case that actually happens: the patient was
    // seen twice, and the consent conversation took place at one of the two visits.
    await recordConsent(
      db,
      repos,
      { patientId: secondary.id, purpose: 'research', decision: 'deny' },
      ctx,
    )
    await recordConsent(db, repos, { patientId: primary.id, purpose: 'care', decision: 'permit' }, ctx)

    await mergePatients(db, repos, primary.id, secondary.id, ctx)

    const all = await listPatientConsents(db, repos, primary.id)
    expect(all).toHaveLength(2)

    // The decisive one: the refusal must still be readable under the survivor.
    const effective = latestConsentPerPurpose(await listPatientConsents(db, repos, primary.id))
    expect(effective.get('research')?.decision).toBe('deny')
    expect(effective.get('care')?.decision).toBe('permit')
  })

  it('does not resurrect a refusal as a permission by losing it', async () => {
    const primary = await repos.patients.create(patientDraft('Traoré'), ctx)
    const secondary = await repos.patients.create(patientDraft('Traoré'), ctx)

    await recordConsent(
      db,
      repos,
      { patientId: primary.id, purpose: 'research', decision: 'permit' },
      ctx,
    )
    // Later, on the duplicate record, the patient changed their mind.
    await recordConsent(
      db,
      repos,
      { patientId: secondary.id, purpose: 'research', decision: 'deny' },
      ctx,
    )
    await mergePatients(db, repos, primary.id, secondary.id, ctx)

    // Losing the alias sweep here would leave ONLY the old permission visible — the patient would
    // be exported to a research dataset after having refused. This is the assertion that says so.
    const effective = latestConsentPerPurpose(await listPatientConsents(db, repos, primary.id))
    expect(effective.get('research')?.decision).toBe('deny')
  })
})

/**
 * Stewardship / SNIS: a patient who declined the « Qualité & pilotage » purpose must not be counted
 * like a consenting one, even though the registry marks it `secondaryUse: true`.
 *
 * Opt-out, not opt-in: the SNIS report is a public-health obligation producing aggregates only. A
 * strict opt-in would empty a mandatory report, and a false report gets worked around.
 */
describe('stewardship reporting exclusion (quality purpose)', () => {
  it('excludes a patient who DECLINED, and only them', async () => {
    const refusing = await repos.patients.create(patientDraft('Refus'), ctx)
    const consenting = await repos.patients.create(patientDraft('Accord'), ctx)
    const silent = await repos.patients.create(patientDraft('Silence'), ctx)

    await recordConsent(db, repos, { patientId: refusing.id, purpose: 'quality', decision: 'deny' }, ctx)
    await recordConsent(
      db,
      repos,
      { patientId: consenting.id, purpose: 'quality', decision: 'permit' },
      ctx,
    )

    const excluded = await patientsExcludedFromQualityReporting(db, repos)
    expect(excluded.has(refusing.id)).toBe(true)
    expect(excluded.has(consenting.id)).toBe(false)
    // Opt-out: having decided nothing does not exclude. That is the difference with research, and
    // it is deliberate — see `isExcludedFromQualityReporting`.
    expect(excluded.has(silent.id)).toBe(false)
    expect(excluded.size).toBe(1)
  })

  it('a refusal on ANOTHER purpose does not exclude from stewardship reporting', async () => {
    const p = await repos.patients.create(patientDraft('Recherche'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'research', decision: 'deny' }, ctx)
    const excluded = await patientsExcludedFromQualityReporting(db, repos)
    expect(excluded.has(p.id)).toBe(false)
  })

  it('honours the LATEST state: a refusal later granted no longer excludes', async () => {
    const p = await repos.patients.create(patientDraft('Change'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'quality', decision: 'deny' }, ctx)
    expect((await patientsExcludedFromQualityReporting(db, repos)).has(p.id)).toBe(true)

    await recordConsent(db, repos, { patientId: p.id, purpose: 'quality', decision: 'permit' }, ctx)
    expect((await patientsExcludedFromQualityReporting(db, repos)).has(p.id)).toBe(false)
  })

  it('reads the decisions of merged records together, and the latest counts', async () => {
    const kept = await repos.patients.create(patientDraft('Fusion'), ctx)
    const duplicate = await repos.patients.create(patientDraft('Doublon'), ctx)
    await recordConsent(
      db,
      repos,
      {
        patientId: duplicate.id,
        purpose: 'quality',
        decision: 'deny',
        effectiveDate: '2026-01-01T08:00:00.000Z',
      },
      ctx,
    )
    await recordConsent(
      db,
      repos,
      { patientId: duplicate.id, purpose: 'research', decision: 'permit' },
      ctx,
    )
    await mergePatients(db, repos, kept.id, duplicate.id, ctx)
    expect([...(await patientsExcludedFromQualityReporting(db, repos))]).toEqual([kept.id])

    await recordConsent(db, repos, { patientId: kept.id, purpose: 'quality', decision: 'permit' }, ctx)
    await recordConsent(db, repos, { patientId: kept.id, purpose: 'research', decision: 'deny' }, ctx)
    expect((await patientsExcludedFromQualityReporting(db, repos)).size).toBe(0)
    expect(await summarizeResearchConsent(db, repos)).toMatchObject({ eligible: 0, patientsTotal: 1 })
  })

  it('reads UNDER key: a refusal stays visible although `decision` is sealed', async () => {
    // The oracle that really counts. `decision` and `purpose` are sealed: counting them off the raw
    // row would return "nobody declined" whatever the number of refusals collected — an empty set
    // looks like a healthy set.
    const p = await repos.patients.create(patientDraft('Scellé'), ctx)
    await recordConsent(db, repos, { patientId: p.id, purpose: 'quality', decision: 'deny' }, ctx)

    const raw = await db.consents.where('del').equals(0).toArray()
    expect(raw.length).toBeGreaterThan(0)
    expect(raw.every((r) => (r as { decision?: unknown }).decision === undefined)).toBe(true)

    expect((await patientsExcludedFromQualityReporting(db, repos)).has(p.id)).toBe(true)
  })
})
