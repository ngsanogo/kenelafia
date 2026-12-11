import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { answerLabel, contentPackSource, conceptToCodeable, unverifiedMappings } from './registry'
import { localCodeOf } from '@kenelafia/domain/coding'
import { buildOmopConcepts } from '@kenelafia/domain/reference/omopVocabulary'
import { UnknownConceptError } from '@kenelafia/domain/errors'

/**
 * The registry is the SSOT of what a stored clinical fact MEANS. These tests pin the boundary
 * between the two honest answers to "I cannot resolve this code" — refuse, or admit — and forbid
 * returning something that only looks resolved.
 */
describe('conceptToCodeable — an unresolvable concept is refused, never invented', () => {
  it('REFUSES an unknown concept code', () => {
    expect(() => conceptToCodeable('concept-absent-du-registre')).toThrow(UnknownConceptError)
  })

  it('a known concept keeps its own label and its external codings', () => {
    const c = conceptToCodeable('poids')
    expect(localCodeOf(c)).toBe('poids')
    // These are exactly what a naive fallback (`localConcept(code, code)`) could not produce: a
    // label that differs from the code, and a coding beyond the local one.
    expect(c.text).toBe('Poids')
    expect(c.coding.map((x) => x.code)).toContain('29463-7')
  })
})

describe('answerLabel — a DISPLAY fallback, which must never reach an export', () => {
  it('resolves a known answer to its label', () => {
    expect(answerLabel('VS_PRESENTATION_FOETALE', 'SIEGE')).toBe('Siège')
  })

  it('falls back to the raw code on an unknown answer — deliberate, and for screens only', () => {
    // A workstation running an older content pack than the peer it synced from can legitimately
    // meet a code it cannot resolve. Blanking a patient chart over one drifted code is worse than
    // showing `SIEGE`: the reader is a clinician, who can see that a raw code is a raw code.
    expect(answerLabel('VS_PRESENTATION_FOETALE', 'CODE_QUI_A_DERIVE')).toBe('CODE_QUI_A_DERIVE')
  })

  it('no exporter borrows that fallback: nothing under src/fhir names answerLabel', () => {
    // A machine receiver has no way to tell a fabricated label from a real one, so the fallback
    // that is right on a screen is wrong in a bundle. `fhir/resources.ts` resolves through
    // `getAnswer(...)?.frLabel` and omits what does not resolve; this keeps it that way.
    const dir = new URL('../fhir/', import.meta.url).pathname
    // The CALL shape, not the name: `resources.ts` explains in prose why it does not use this
    // function, and an import that is never called fabricates nothing (lint rejects unused ones).
    const calls = (source: string) => /\banswerLabel\s*\(/.test(source)
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))

    // A sweep that finds nothing must first prove it looked, and that it can see:
    // without these two, the assertion below stays green over an empty directory or a broken needle.
    expect(files.length).toBeGreaterThan(0)
    expect(calls('const label = (c: string) => answerLabel(answerSet, c)')).toBe(true)

    expect(files.filter((f) => calls(readFileSync(dir + f, 'utf8')))).toEqual([])
  })
})

describe('unverifiedMappings — the crosswalk debt, counted so it is not invisible', () => {
  // This is a DEBT LEDGER, not a moving metric: the number below is pinned on purpose. Every external
  // code the pack ships as legacy shorthand (relationship `unverified`) still travels into FHIR/OMOP as
  // if reviewed (registry.ts). Pinning the exact count means the day a crosswalk is actually reviewed —
  // flipping one mapping to `same-as` — or a new unverified code is added, this test turns red and
  // forces the change to be a deliberate, reviewed edit rather than a silent drift. Re-run
  // `pnpm content:sign` when the pack data changes.
  it('reports exactly the mappings nobody has verified yet', () => {
    const debt = unverifiedMappings()
    const bySystem = debt.reduce<Record<string, number>>((acc, e) => {
      acc[e.system] = (acc[e.system] ?? 0) + 1
      return acc
    }, {})
    // Only LOINC candidates remain: the pack ships no ICD-10 code, and SNOMED CT is absent on
    // purpose: the product does not ship SNOMED identifiers.
    expect(bySystem).toEqual({ loinc: 25 })
    expect(bySystem.snomed).toBeUndefined()
    expect(debt).toHaveLength(25)

    const byScope = debt.reduce<Record<string, number>>((acc, e) => {
      acc[e.scope] = (acc[e.scope] ?? 0) + 1
      return acc
    }, {})
    expect(byScope).toEqual({ concept: 25 })
  })

  it('every reported entry names a real owner and a resolvable external code', () => {
    // Guards against a debt ledger that counts phantom rows: each entry must carry an owner, a
    // known coding system, and a non-empty external code — the three fields that make the number
    // actionable rather than decorative.
    for (const entry of unverifiedMappings()) {
      expect(entry.owner).toBeTruthy()
      expect(['concept', 'answer']).toContain(entry.scope)
      expect(['loinc', 'snomed', 'icd10']).toContain(entry.system)
      expect(entry.code).toBeTruthy()
    }
  })
})

/**
 * The OMOP vocabulary seed lives in `@kenelafia/domain`, which cannot read this registry, so it
 * writes its list of recorded units by hand. The warehouse resolves a measurement's
 * `unit_concept_id` from those rows: a unit missing there exports as 0, and a unit left there after
 * its last concept went is a row nothing records. The two lists are held equal here.
 */
describe('the OMOP vocabulary seed carries exactly the units the registry records', () => {
  it('every UCUM unit a concept records has a seeded concept, and no other unit is seeded', () => {
    const recorded = new Set(contentPackSource().concepts.flatMap((c) => c.unitCode ?? []))
    const seeded = new Set(
      buildOmopConcepts()
        .filter((r) => r.vocabulary_id === 'UCUM')
        .map((r) => r.concept_code),
    )
    expect(recorded.size).toBeGreaterThan(0)
    expect([...recorded].filter((u) => !seeded.has(u))).toEqual([])
    expect([...seeded].filter((u) => !recorded.has(u))).toEqual([])
  })
})
