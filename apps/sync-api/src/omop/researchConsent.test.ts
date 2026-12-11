import { describe, expect, it } from 'vitest'
import type { Consent } from '@kenelafia/domain/entities'
import { researchPermittedPatients } from './researchConsent.js'

let sequence = 0

/** A consent decision of one patient: a general research permit unless told otherwise. */
function consent(patientId: string, over: Partial<Consent> = {}): Consent {
  sequence += 1
  return {
    id: `consent-${sequence}`,
    kind: 'Consent',
    siteId: 'site-a',
    version: 1,
    updatedAtHlc: `hlc-${sequence}`,
    deletedAt: null,
    del: 0,
    patientId,
    purpose: 'research',
    decision: 'permit',
    effectiveDate: '2026-01-01',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  } as Consent
}

const noMerge = (patientId: string) => patientId

describe('researchPermittedPatients', () => {
  it.each([
    { history: 'an explicit research permit', consents: [consent('p')], carried: true },
    { history: 'no decision at all', consents: [], carried: false },
    {
      history: 'a research permit, then an objection to secondary use',
      consents: [
        consent('p', { updatedAt: '2026-01-01T00:00:00.000Z' }),
        consent('p', {
          purpose: 'secondary-reuse',
          decision: 'deny',
          updatedAt: '2026-02-01T00:00:00.000Z',
        }),
      ],
      carried: false,
    },
    {
      history: 'a permit for one study only',
      consents: [consent('p', { studyId: 'study-1' })],
      carried: false,
    },
    {
      history: 'a research permit, then a research refusal',
      consents: [
        consent('p', { updatedAt: '2026-01-01T00:00:00.000Z' }),
        consent('p', { decision: 'deny', updatedAt: '2026-02-01T00:00:00.000Z' }),
      ],
      carried: false,
    },
  ])('carries a patient whose history is $history: $carried', ({ consents, carried }) => {
    const permitted = researchPermittedPatients(consents, noMerge)

    expect(permitted.has('p')).toBe(carried)
  })

  it("leaves out the surviving record when the person's objection sits on a merged duplicate", () => {
    const consents = [
      consent('survivor'),
      consent('duplicate', { purpose: 'secondary-reuse', decision: 'deny' }),
    ]
    const rootOf = (id: string) => (id === 'duplicate' ? 'survivor' : id)

    const permitted = researchPermittedPatients(consents, rootOf)

    expect([...permitted]).toEqual([])
  })

  it("carries the surviving record when the person's research permit sits on a merged duplicate", () => {
    const consents = [consent('duplicate')]
    const rootOf = (id: string) => (id === 'duplicate' ? 'survivor' : id)

    const permitted = researchPermittedPatients(consents, rootOf)

    expect([...permitted]).toEqual(['survivor'])
  })

  it("never lends one patient's permit to another", () => {
    const consents = [consent('a'), consent('b', { decision: 'deny' })]

    const permitted = researchPermittedPatients(consents, noMerge)

    expect([...permitted]).toEqual(['a'])
  })
})
