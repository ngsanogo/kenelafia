import { describe, expect, it } from 'vitest'
import { applyCodingPack, codingPackProblems, ICD10_PATTERN } from './codingPack'
import shippedPack from './coding-pack.json'
import { validateContentPack } from './registry'
import type { ValueSetDef } from './types'

// Made-up codes from U90–U99, a block the classification assigns to no diagnosis.
const DIAGNOSES: ValueSetDef = {
  id: 'VS_DX',
  frLabel: 'Diagnostics',
  answers: [
    { code: 'PALUDISME', frLabel: 'Paludisme' },
    { code: 'ASTHME', frLabel: 'Asthme' },
  ],
}
const OTHER: ValueSetDef = {
  id: 'VS_OUI_NON',
  frLabel: 'Oui / non',
  answers: [{ code: 'OUI', frLabel: 'Oui' }],
}
const SETS = [DIAGNOSES, OTHER]
const DX_IDS = new Set(['VS_DX'])

function pack(icd10: Record<string, unknown>): unknown {
  return { format: 'kenelafia-coding-pack', v: 1, icd10 }
}

describe('the coding pack in this tree', () => {
  // The operator's check after filling the pack (docs/runbooks/clinical-content-ceremony.md).
  it('leaves the content pack valid', () => {
    expect(validateContentPack()).toEqual([])
  })

  it('ships empty: the project distributes no ICD-10 code', () => {
    expect(shippedPack).toEqual({ format: 'kenelafia-coding-pack', v: 1, icd10: {} })
  })
})

describe('applyCodingPack', () => {
  it('sets icd10 on the diagnosis answers the pack names, and only there', () => {
    const out = applyCodingPack(SETS, pack({ 'VS_DX/PALUDISME': 'U99.0' }), DX_IDS)
    expect(out[0].answers.find((a) => a.code === 'PALUDISME')?.icd10).toBe('U99.0')
    expect(out[0].answers.find((a) => a.code === 'ASTHME')?.icd10).toBeUndefined()
    expect(out[1]).toBe(OTHER)
    // The catalogue itself is left as written.
    expect(DIAGNOSES.answers[0].icd10).toBeUndefined()
  })

  it('applies nothing from an empty or misshapen pack', () => {
    expect(applyCodingPack(SETS, pack({}), DX_IDS)).toEqual(SETS)
    expect(applyCodingPack(SETS, { format: 'other', v: 1, icd10: {} }, DX_IDS)).toEqual(SETS)
    expect(applyCodingPack(SETS, null, DX_IDS)).toEqual(SETS)
  })

  it('never applies an entry it refuses: malformed code, unknown answer, non-diagnosis set', () => {
    const out = applyCodingPack(
      SETS,
      pack({ 'VS_DX/PALUDISME': 'u99', 'VS_DX/ABSENT': 'U98.1', 'VS_OUI_NON/OUI': 'U97' }),
      DX_IDS,
    )
    expect(out.flatMap((v) => v.answers).filter((a) => a.icd10)).toEqual([])
  })
})

describe('codingPackProblems — the ICD-10 channel fails closed', () => {
  it('names each refused entry', () => {
    expect(
      codingPackProblems(
        pack({
          'VS_DX/PALUDISME': 'U99.0',
          'VS_DX/ASTHME': 'U99.123',
          'VS_DX/ABSENT': 'U98.1',
          'VS_OUI_NON/OUI': 'U97',
        }),
        SETS,
        DX_IDS,
      ),
    ).toEqual([
      'Coding pack: malformed ICD-10 for VS_DX/ASTHME: U99.123',
      'Coding pack: VS_DX/ABSENT names no answer of a diagnosis value set',
      'Coding pack: VS_OUI_NON/OUI names no answer of a diagnosis value set',
    ])
  })

  it('refuses a file of another format or version', () => {
    expect(
      codingPackProblems({ format: 'kenelafia-coding-pack', v: 2, icd10: {} }, SETS, DX_IDS),
    ).toHaveLength(1)
    expect(
      codingPackProblems({ format: 'kenelafia-coding-pack', v: 1, icd10: [] }, SETS, DX_IDS),
    ).toHaveLength(1)
  })

  it('refuses an ICD-10 code written in a catalogue instead of the pack', () => {
    const written: ValueSetDef = {
      ...DIAGNOSES,
      answers: [{ code: 'PALUDISME', frLabel: 'Paludisme', icd10: 'U99.0' }],
    }
    expect(codingPackProblems(pack({}), [written], DX_IDS)).toEqual([
      'ICD-10 written in the catalogue at VS_DX/PALUDISME: only the coding pack supplies one',
    ])
  })
})

describe('ICD10_PATTERN — a format check only', () => {
  it.each(['U99', 'U99.0', 'U99.01'])('accepts %s', (code) => {
    expect(ICD10_PATTERN.test(code)).toBe(true)
  })
  it.each(['u99', 'U9', 'U99.', 'U99.012', 'U99-0', ''])('refuses %s', (code) => {
    expect(ICD10_PATTERN.test(code)).toBe(false)
  })
})
