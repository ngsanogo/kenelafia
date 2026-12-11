import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { finishEncounter, startEncounter } from './clinical'
import { recordAllergy } from './allergies'
import { recordCondition } from './conditions'
import { diagnosisConceptCodes, getConcept, getValueSet } from '@/clinical/registry'
import {
  buildUnifiedClinicalTimeline,
  mergeUnifiedTimelineEvents,
  type UnifiedTimelineEvent,
  type UnifiedTimelineKind,
} from './unifiedClinicalTimeline'

function event(
  kind: UnifiedTimelineKind,
  at: string,
  sortId: string,
  title = sortId,
): UnifiedTimelineEvent {
  return {
    kind,
    at,
    sortId,
    title,
    target: { type: kind === 'visit' ? 'encounter' : kind, id: sortId },
  }
}

function anyDiagnosis(): { conceptCode: string; code: string } {
  for (const conceptCode of diagnosisConceptCodes()) {
    const answerSet = getConcept(conceptCode)?.answerSet
    if (!answerSet) continue
    const answers = getValueSet(answerSet)?.answers ?? []
    const first = answers[0]
    if (first) return { conceptCode, code: first.code }
  }
  throw new Error('no diagnosis concept with answers in the registry')
}

describe('mergeUnifiedTimelineEvents', () => {
  it('sorts newest first and breaks ties by sortId', () => {
    const merged = mergeUnifiedTimelineEvents([
      event('allergy', '2024-01-01T10:00:00.000Z', 'b'),
      event('visit', '2024-06-01T10:00:00.000Z', 'a'),
      event('prescription', '2024-06-01T10:00:00.000Z', 'c'),
    ])
    expect(merged.map((e) => e.sortId)).toEqual(['a', 'c', 'b'])
  })

  it('filters by includeKinds before limiting', () => {
    const merged = mergeUnifiedTimelineEvents(
      [
        event('visit', '2024-06-01T10:00:00.000Z', 'v1'),
        event('prescription', '2024-05-01T10:00:00.000Z', 'rx1'),
        event('allergy', '2024-04-01T10:00:00.000Z', 'al1'),
      ],
      { includeKinds: ['prescription', 'allergy'], limit: 10 },
    )
    expect(merged.map((e) => e.kind)).toEqual(['prescription', 'allergy'])
  })

  it('applies limit after sort', () => {
    const merged = mergeUnifiedTimelineEvents(
      [
        event('visit', '2024-03-01T10:00:00.000Z', 'v3'),
        event('visit', '2024-01-01T10:00:00.000Z', 'v1'),
        event('visit', '2024-02-01T10:00:00.000Z', 'v2'),
      ],
      { limit: 2 },
    )
    expect(merged.map((e) => e.sortId)).toEqual(['v3', 'v2'])
  })

  it('returns an empty list when limit is zero', () => {
    expect(
      mergeUnifiedTimelineEvents([event('visit', '2024-01-01T00:00:00.000Z', 'v')], { limit: 0 }),
    ).toEqual([])
  })
})

describe('buildUnifiedClinicalTimeline', () => {
  let dbCounter = 0
  let db: KenelafiaDB
  let repos: Repositories
  let dbName: string
  let patientId: string
  const ctx: WriteContext = {
    siteId: 'site-1',
    deviceId: 'device-1',
    userId: 'user-1',
    role: 'ItAdmin',
  }

  beforeEach(async () => {
    dbName = `test-unified-timeline-${dbCounter++}`
    db = openDb(dbName)
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    repos = makeRepositories(db, kp)
    const site: SiteSingleton = {
      key: SINGLETON.site,
      siteId: ctx.siteId,
      name: 'CSCOM',
      codePrefix: 'CSK',
      createdAt: nowIso(),
      enrolledBy: ctx.userId,
    }
    await db.singletons.put(site)
    const p = await repos.patients.create(
      {
        family: 'Diallo',
        given: ['Mariam'],
        gender: 'female',
        birthDate: '1990-03-15',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    patientId = p.id
  })

  afterEach(async () => {
    db.close()
    await Dexie.delete(dbName)
  })

  it('aggregates finished visits, allergies and conditions newest first', async () => {
    const enc = await startEncounter(
      db,
      repos,
      {
        patientId,
        typeCode: 'GEN',
        typeLabel: 'Consultation générale',
        at: '2024-06-10T09:00:00.000Z',
      },
      ctx,
    )
    await finishEncounter(db, repos, enc.id, '2024-06-10T09:30:00.000Z', ctx)
    await recordAllergy(
      db,
      repos,
      {
        patientId,
        allergenCode: 'PENICILLINE',
        recordedAt: '2024-05-01T08:00:00.000Z',
      },
      ctx,
    )
    await recordCondition(
      db,
      repos,
      {
        patientId,
        ...anyDiagnosis(),
        recordedAt: '2024-07-01T11:00:00.000Z',
      },
      ctx,
    )

    const events = await buildUnifiedClinicalTimeline(db, repos, patientId, {
      includeKinds: ['visit', 'allergy', 'condition'],
      limit: 20,
    })

    expect(events.map((e) => e.kind)).toEqual(['condition', 'visit', 'allergy'])
    expect(events[1]?.target).toEqual({ type: 'encounter', id: enc.id })
    expect(events.some((e) => e.kind === 'allergy' && e.title.length > 0)).toBe(true)
  })

  it('omits imaging when includeKinds excludes it', async () => {
    const events = await buildUnifiedClinicalTimeline(db, repos, patientId, {
      includeKinds: ['visit', 'allergy'],
    })
    expect(events.every((e) => e.kind === 'visit' || e.kind === 'allergy')).toBe(true)
  })
})
