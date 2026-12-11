import { describe, expect, it } from 'vitest'
import { DRUG_INTERACTIONS } from '@kenelafia/domain/reference/drugInteractions'
import { signedDrugInteractions } from './signedSafetyCatalog'

describe('signedDrugInteractions', () => {
  it('projects every pack interaction with a display label', () => {
    const rules = signedDrugInteractions()
    expect(rules.length).toBe(DRUG_INTERACTIONS.length)
    for (const rule of rules) {
      expect(rule.code).toBeTruthy()
      expect(rule.frLabel.length).toBeGreaterThan(0)
      expect(rule.classesA.length).toBeGreaterThan(0)
      expect(rule.classesB.length).toBeGreaterThan(0)
    }
  })

  it('keeps the drug families aligned with the domain table for known codes', () => {
    const byCode = new Map(signedDrugInteractions().map((r) => [r.code, r]))
    for (const shipped of DRUG_INTERACTIONS) {
      const fromPack = byCode.get(shipped.code)
      expect(fromPack?.classesA).toEqual([...shipped.classesA])
      expect(fromPack?.classesB).toEqual([...shipped.classesB])
      expect(fromPack?.severity).toBe(shipped.severity)
      expect(fromPack?.frLabel).toBe(shipped.frLabel)
    }
  })
})
