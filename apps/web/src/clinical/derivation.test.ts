import { describe, expect, it } from 'vitest'
import { DERIVATION_RULE, derivationProvenance } from './derivation'
import { EMBEDDED_SIGNED_PACK } from './contentTrust'
import { CONTENT_HEADLINE_VERSION } from './registry'

describe('derivation provenance', () => {
  it('pins the exact signed content that ran', () => {
    const p = derivationProvenance(DERIVATION_RULE.cpnRiskLevel)
    expect(p.rule).toBe(DERIVATION_RULE.cpnRiskLevel)
    // Not just "some string": it must be the hash of the pack this build actually ships, otherwise
    // the stamp cannot tell two different threshold sets apart — which is its only job.
    expect(p.contentHash).toBe(EMBEDDED_SIGNED_PACK?.manifest.contentHash ?? 'unsigned')
    // Names the REAL fallback (`CONTENT_HEADLINE_VERSION`, what `derivationProvenance` actually
    // falls back to) so the assertion pins an exact value on BOTH branches, rather than accepting
    // any string.
    expect(p.contentVersion).toBe(
      EMBEDDED_SIGNED_PACK?.manifest.contentVersion ?? CONTENT_HEADLINE_VERSION,
    )
  })

  it('records inputs that live OUTSIDE the signed pack', () => {
    // The ANC calendar is mutable site configuration: the same pack + the same LMP yield different
    // dates under FANC4 and WHO8, so a stamp without it is not a recipe.
    const p = derivationProvenance(DERIVATION_RULE.cpnNextVisitDate, {
      schedule: 'WHO8',
      visitCode: 'CPN2',
    })
    expect(p.params).toEqual({ schedule: 'WHO8', visitCode: 'CPN2' })
  })

  it('omits params entirely when there are none (no empty object noise)', () => {
    expect(derivationProvenance('x').params).toBeUndefined()
    expect(derivationProvenance('x', {}).params).toBeUndefined()
  })

  it('never silently drops the hash when the build ships no signed pack', () => {
    // `'unsigned'` is a FACT worth storing: a missing stamp and an unsigned stamp are different
    // situations, and only one of them means someone forgot to sign.
    const p = derivationProvenance('x')
    expect(p.contentHash).toBeTruthy()
    expect(typeof p.contentHash).toBe('string')
  })
})
