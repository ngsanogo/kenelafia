import { describe, it, expect } from 'vitest'
import {
  CONSENT_PURPOSES,
  consentScopeKey,
  effectiveDecision,
  effectiveResearchDecision,
  getConsentPurpose,
  isEligibleForResearch,
  isExcludedFromQualityReporting,
  isOpposedToSecondaryReuse,
  isPermitted,
  latestConsentPerPurpose,
  secondaryReuseOppositionAt,
  tallyResearchEligibility,
} from './consent'
import type { Consent } from './entities'

function consent(p: Partial<Consent> & Pick<Consent, 'purpose' | 'decision' | 'updatedAt'>): Consent {
  return {
    kind: 'Consent',
    id: p.id ?? `${p.purpose}-${p.updatedAt}`,
    patientId: 'pat-1',
    siteId: 's',
    originDeviceId: 'd',
    version: p.version ?? 1,
    createdAt: p.updatedAt,
    createdBy: 'u',
    createdDevice: 'd',
    updatedBy: 'u',
    updatedDevice: 'd',
    updatedAtHlc: 'h',
    deletedAt: p.deletedAt ?? null,
    del: p.deletedAt ? 1 : 0,
    schemaVersion: 1,
    effectiveDate: p.updatedAt,
    ...p,
  }
}

describe('consent — effective decision', () => {
  it('defaults to refusal until a decision is recorded', () => {
    expect(effectiveDecision([], 'research')).toBeUndefined()
    expect(isPermitted([], 'research')).toBe(false)
  })

  it('the most recent decision wins (consent then revocation)', () => {
    const records = [
      consent({ purpose: 'research', decision: 'permit', updatedAt: '2026-01-01T10:00:00.000Z' }),
      consent({ purpose: 'research', decision: 'deny', updatedAt: '2026-03-01T10:00:00.000Z' }),
    ]
    expect(effectiveDecision(records, 'research')).toBe('deny')
    expect(isPermitted(records, 'research')).toBe(false)
  })

  it('revocation then a fresh consent → permitted', () => {
    const records = [
      consent({ purpose: 'data-sharing', decision: 'deny', updatedAt: '2026-01-01T10:00:00.000Z' }),
      consent({ purpose: 'data-sharing', decision: 'permit', updatedAt: '2026-06-01T10:00:00.000Z' }),
    ]
    expect(isPermitted(records, 'data-sharing')).toBe(true)
  })

  it('each purpose is independent', () => {
    const records = [
      consent({ purpose: 'quality', decision: 'permit', updatedAt: '2026-01-01T10:00:00.000Z' }),
      consent({ purpose: 'research', decision: 'deny', updatedAt: '2026-01-01T10:00:00.000Z' }),
    ]
    expect(isPermitted(records, 'quality')).toBe(true)
    expect(isPermitted(records, 'research')).toBe(false)
    expect(latestConsentPerPurpose(records).size).toBe(2)
  })

  it('ignores deleted decisions (tombstone)', () => {
    const records = [
      consent({
        purpose: 'research',
        decision: 'permit',
        updatedAt: '2026-05-01T10:00:00.000Z',
        deletedAt: '2026-05-02T00:00:00.000Z',
      }),
      consent({ purpose: 'research', decision: 'deny', updatedAt: '2026-01-01T10:00:00.000Z' }),
    ]
    expect(effectiveDecision(records, 'research')).toBe('deny') // the deleted consent is ignored
  })

  it('catalogue: care is not a secondary use, the others are', () => {
    expect(CONSENT_PURPOSES.find((p) => p.id === 'care')?.secondaryUse).toBe(false)
    expect(CONSENT_PURPOSES.filter((p) => p.secondaryUse).map((p) => p.id)).toEqual([
      'quality',
      'research',
      'data-sharing',
      'secondary-reuse',
    ])
  })
})

describe('research eligibility — strict opt-in + per study (§5.5)', () => {
  const t = (n: number) => `2026-0${n}-01T10:00:00.000Z`

  it('defaults to EXCLUDED until a research decision is recorded', () => {
    expect(isEligibleForResearch([])).toBe(false)
    expect(isEligibleForResearch([], 'ETUDE-X')).toBe(false)
    expect(effectiveResearchDecision([])).toBeUndefined()
  })

  it('GENERAL research consent: explicit agreement ⇒ eligible', () => {
    const recs = [consent({ id: 'g1', purpose: 'research', decision: 'permit', updatedAt: t(1) })]
    expect(isEligibleForResearch(recs)).toBe(true)
    expect(isEligibleForResearch(recs, 'ETUDE-X')).toBe(true) // no study-level decision ⇒ falls back to the general one
  })

  it('scope key: research is scoped per study, the other purposes are not', () => {
    expect(consentScopeKey('research', 'ETUDE-X')).toBe('research§ETUDE-X')
    expect(consentScopeKey('research')).toBe('research')
    expect(consentScopeKey('quality', 'ETUDE-X')).toBe('quality') // studyId ignored outside research
  })

  it('a STUDY-level decision overrides the general consent (targeted refusal)', () => {
    const recs = [
      consent({ id: 'g1', purpose: 'research', decision: 'permit', updatedAt: t(1) }),
      consent({ id: 's1', purpose: 'research', decision: 'deny', studyId: 'ETUDE-X', updatedAt: t(2) }),
    ]
    expect(isEligibleForResearch(recs, 'ETUDE-X')).toBe(false) // refusal targeted at X
    expect(isEligibleForResearch(recs, 'ETUDE-Y')).toBe(true) // Y falls back to the general consent
    expect(isEligibleForResearch(recs)).toBe(true) // general consent unchanged
  })

  it('STUDY-level consent despite a general refusal', () => {
    const recs = [
      consent({ id: 'g1', purpose: 'research', decision: 'deny', updatedAt: t(1) }),
      consent({
        id: 's1',
        purpose: 'research',
        decision: 'permit',
        studyId: 'ETUDE-X',
        updatedAt: t(2),
      }),
    ]
    expect(isEligibleForResearch(recs, 'ETUDE-X')).toBe(true) // targeted consent
    expect(isEligibleForResearch(recs, 'ETUDE-Y')).toBe(false) // Y falls back to the general refusal
    expect(isEligibleForResearch(recs)).toBe(false)
  })

  it('revoking a study: the latest word for that study wins', () => {
    const recs = [
      consent({ id: 's1', purpose: 'research', decision: 'permit', studyId: 'X', updatedAt: t(1) }),
      consent({
        id: 's2',
        purpose: 'research',
        decision: 'deny',
        studyId: 'X',
        updatedAt: t(3),
        supersedes: 's1',
      }),
    ]
    expect(effectiveResearchDecision(recs, 'X')).toBe('deny')
    expect(isEligibleForResearch(recs, 'X')).toBe(false)
  })

  it('aggregate tally: counts consents and refusals, ignores the undecided', () => {
    const patientA = [consent({ id: 'a', purpose: 'research', decision: 'permit', updatedAt: t(1) })]
    const patientB = [consent({ id: 'b', purpose: 'research', decision: 'deny', updatedAt: t(1) })]
    const patientC = [consent({ id: 'c', purpose: 'quality', decision: 'permit', updatedAt: t(1) })] // not research
    const patientD: Consent[] = [] // nothing decided
    const tally = tallyResearchEligibility([patientA, patientB, patientC, patientD])
    expect(tally).toEqual({ eligible: 1, denied: 1 })
  })

  it('per-study tally: the study filter changes the count', () => {
    const p1 = [
      consent({ id: 'p1g', purpose: 'research', decision: 'permit', updatedAt: t(1) }),
      consent({ id: 'p1x', purpose: 'research', decision: 'deny', studyId: 'X', updatedAt: t(2) }),
    ]
    const p2 = [consent({ id: 'p2g', purpose: 'research', decision: 'permit', updatedAt: t(1) })]
    // General: both have consented.
    expect(tallyResearchEligibility([p1, p2])).toEqual({ eligible: 2, denied: 0 })
    // Study X: p1 refused X, p2 falls back to its general consent.
    expect(tallyResearchEligibility([p1, p2], 'X')).toEqual({ eligible: 1, denied: 1 })
  })

  it('secondary-reuse opposition blocks research eligibility even with a research permit', () => {
    const recs = [
      consent({ id: 'r1', purpose: 'research', decision: 'permit', updatedAt: t(1) }),
      consent({
        id: 'o1',
        purpose: 'secondary-reuse',
        decision: 'deny',
        updatedAt: t(2),
        effectiveDate: t(2),
      }),
    ]
    expect(isOpposedToSecondaryReuse(recs)).toBe(true)
    expect(secondaryReuseOppositionAt(recs)).toBe(t(2))
    expect(isEligibleForResearch(recs)).toBe(false)
    expect(isEligibleForResearch(recs, 'ETUDE-X')).toBe(false)
  })
})

describe('consent — which decision is the current one', () => {
  it('a decision that replaces another is current even when its clock is earlier', () => {
    const refusal = consent({
      id: 'refusal',
      purpose: 'research',
      decision: 'deny',
      updatedAt: '2026-03-01',
    })
    const replacement = consent({
      id: 'replacement',
      purpose: 'research',
      decision: 'permit',
      updatedAt: '2026-02-01',
      supersedes: 'refusal',
    })

    expect(effectiveDecision([refusal, replacement], 'research')).toBe('permit')
    expect(effectiveDecision([replacement, refusal], 'research')).toBe('permit')
  })

  it('between two concurrent decisions recorded at the same time, the higher version is current', () => {
    const v1 = consent({
      id: 'b',
      purpose: 'research',
      decision: 'deny',
      updatedAt: '2026-03-01',
      version: 1,
    })
    const v2 = consent({
      id: 'a',
      purpose: 'research',
      decision: 'permit',
      updatedAt: '2026-03-01',
      version: 2,
    })

    expect(effectiveDecision([v1, v2], 'research')).toBe('permit')
    expect(effectiveDecision([v2, v1], 'research')).toBe('permit')
  })

  it('between two concurrent decisions identical but for the answer, the refusal is current', () => {
    const permit = consent({ id: 'z', purpose: 'research', decision: 'permit', updatedAt: '2026-03-01' })
    const deny = consent({ id: 'a', purpose: 'research', decision: 'deny', updatedAt: '2026-03-01' })

    expect(effectiveDecision([permit, deny], 'research')).toBe('deny')
    expect(effectiveDecision([deny, permit], 'research')).toBe('deny')
  })

  it('between two concurrent refusals identical but for the id, the same one is current in any order', () => {
    const first = consent({
      id: 'a',
      purpose: 'secondary-reuse',
      decision: 'deny',
      updatedAt: '2026-03-01',
      effectiveDate: '2026-02-10',
    })
    const second = consent({
      id: 'b',
      purpose: 'secondary-reuse',
      decision: 'deny',
      updatedAt: '2026-03-01',
      effectiveDate: '2026-02-20',
    })

    expect(secondaryReuseOppositionAt([first, second])).toBe('2026-02-20')
    expect(secondaryReuseOppositionAt([second, first])).toBe('2026-02-20')
  })
})

describe('consent — quality reporting is opt-out', () => {
  it.each([
    { history: 'no decision', records: [], excluded: false },
    {
      history: 'a permit',
      records: [consent({ purpose: 'quality', decision: 'permit', updatedAt: '2026-01-01' })],
      excluded: false,
    },
    {
      history: 'a refusal',
      records: [consent({ purpose: 'quality', decision: 'deny', updatedAt: '2026-01-01' })],
      excluded: true,
    },
    {
      history: 'a refusal of research only',
      records: [consent({ purpose: 'research', decision: 'deny', updatedAt: '2026-01-01' })],
      excluded: false,
    },
  ])('$history: excluded from quality reporting = $excluded', ({ records, excluded }) => {
    expect(isExcludedFromQualityReporting(records)).toBe(excluded)
  })
})

describe('consent — the date of an objection to secondary use', () => {
  it('has none while the patient has not objected', () => {
    const permit = consent({ purpose: 'secondary-reuse', decision: 'permit', updatedAt: '2026-01-01' })

    expect(secondaryReuseOppositionAt([permit])).toBeUndefined()
  })

  it('is the effective date of the objection', () => {
    const deny = consent({
      purpose: 'secondary-reuse',
      decision: 'deny',
      updatedAt: '2026-03-01',
      effectiveDate: '2026-02-15',
    })

    expect(secondaryReuseOppositionAt([deny])).toBe('2026-02-15')
  })
})

describe('consent — the catalogue of purposes', () => {
  it.each(CONSENT_PURPOSES.map((p) => [p.id, p] as const))(
    'finds the purpose %s by its id',
    (id, purpose) => {
      expect(getConsentPurpose(id)).toEqual(purpose)
    },
  )
})
