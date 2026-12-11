import { describe, expect, it } from 'vitest'
import { SYNCABLE_ENTITY_KINDS } from '@kenelafia/api-contract'
import { effectiveResearchDecision, isEligibleForResearch, latestConsentByScope } from './consent'
import type { Consent, ConsentDecision } from './entities'

/**
 * Consent is the LEGAL gate on secondary use. It replicates across workstations, so concurrent
 * decisions are possible — every workstation must resolve them the SAME way, and a tie between a
 * refusal and an agreement must never come down to a coin toss.
 */

let seq = 0
function consent(over: Partial<Consent> & { decision: ConsentDecision }): Consent {
  seq += 1
  return {
    id: `c-${seq}`,
    kind: 'Consent',
    siteId: 's',
    originDeviceId: 'd',
    version: 1,
    createdAt: '2026-03-01T10:00:00.000Z',
    createdBy: 'u',
    createdDevice: 'd',
    updatedAt: '2026-03-01T10:00:00.000Z',
    updatedBy: 'u',
    updatedDevice: 'd',
    updatedAtHlc: '1',
    deletedAt: null,
    del: 0,
    schemaVersion: 1,
    patientId: 'p-1',
    purpose: 'research',
    effectiveDate: '2026-03-01',
    ...over,
  }
}

describe('consent replicates, and resolves the same way everywhere', () => {
  it('is part of what the server replicates (it is the legal gate, not an optional extra)', () => {
    expect(SYNCABLE_ENTITY_KINDS).toContain('Consent')
  })

  it('a refusal wins a TIE against an agreement — never the higher id', () => {
    // Two workstations, no coordination, same instant: breaking the tie by `id` would amount to
    // drawing lots for the right to exploit a patient's data.
    const permit = consent({ id: 'c-zzz', decision: 'permit' })
    const deny = consent({ id: 'c-aaa', decision: 'deny' })
    expect(isEligibleForResearch([permit, deny])).toBe(false)
    // Order of arrival must not change the answer either.
    expect(isEligibleForResearch([deny, permit])).toBe(false)
  })

  it('a genuinely later decision still wins, refusal or not', () => {
    // Fail-closed applies to TIES, not to the patient changing their mind.
    const deny = consent({ decision: 'deny', updatedAt: '2026-03-01T10:00:00.000Z' })
    const permit = consent({ decision: 'permit', updatedAt: '2026-03-02T10:00:00.000Z' })
    expect(isEligibleForResearch([deny, permit])).toBe(true)
    expect(isEligibleForResearch([permit, deny])).toBe(true)
  })

  it('two workstations converge on the same head whatever the arrival order', () => {
    const first = consent({ id: 'c-first', decision: 'permit', updatedAt: '2026-03-01T10:00:00.000Z' })
    // Device A supersedes it; device B, offline, supersedes the SAME record → a fork.
    const fromA = consent({
      id: 'c-a',
      decision: 'deny',
      supersedes: 'c-first',
      updatedAt: '2026-03-05T09:00:00.000Z',
    })
    const fromB = consent({
      id: 'c-b',
      decision: 'permit',
      supersedes: 'c-first',
      updatedAt: '2026-03-06T09:00:00.000Z',
    })
    const headOf = (records: Consent[]) => latestConsentByScope(records).get('research')?.id
    // Whatever order the sync delivers them in, every workstation must name the same head.
    expect(headOf([first, fromA, fromB])).toBe('c-b')
    expect(headOf([fromB, first, fromA])).toBe('c-b')
    expect(headOf([fromA, fromB, first])).toBe('c-b')
  })

  it('a per-study refusal still overrides a general agreement across devices', () => {
    const general = consent({ decision: 'permit', updatedAt: '2026-03-01T10:00:00.000Z' })
    const study = consent({
      decision: 'deny',
      studyId: 'ETUDE-PALU',
      updatedAt: '2026-03-01T10:00:00.000Z',
    })
    expect(effectiveResearchDecision([general, study], 'ETUDE-PALU')).toBe('deny')
    expect(effectiveResearchDecision([study, general], 'ETUDE-PALU')).toBe('deny')
    // …while the general agreement still stands for any other study.
    expect(effectiveResearchDecision([general, study], 'ETUDE-CPN')).toBe('permit')
  })

  it('stays strict opt-in: no decision at all means excluded', () => {
    expect(isEligibleForResearch([])).toBe(false)
  })
})
