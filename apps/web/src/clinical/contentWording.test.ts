import { describe, expect, it } from 'vitest'
import { THRESHOLDS } from './cpnContent'
import { contentPackSource } from './registry'
import { evaluateAlerts } from './alerts'

/** User-visible clinical strings must not carry internal team notes (benchmarks, open questions). */
const INTERNAL = /openQuestion|benchmark|\bMVP\b|à trancher/i

describe('clinical content wording carries no internal notes', () => {
  const pack = contentPackSource()
  const texts: [string, string][] = [
    ...THRESHOLDS.flatMap((t): [string, string][] => [
      [`threshold ${t.conceptCode} rule`, t.rule],
      [`threshold ${t.conceptCode} source`, t.source],
    ]),
    ...pack.concepts.flatMap((c): [string, string][] => [
      [`concept ${c.code} label`, c.frLabel],
      [`concept ${c.code} source`, c.source ?? ''],
    ]),
    ...pack.valueSets.flatMap((v): [string, string][] => [
      [`value set ${v.id}`, v.frLabel],
      ...v.answers.map((a): [string, string] => [`answer ${v.id}/${a.code}`, a.frLabel]),
    ]),
  ]

  it('the sweep reads the whole pack', () => {
    expect(texts.length, 'the sweep found too little to be looking at the pack').toBeGreaterThan(600)
  })

  it.each(texts)('%s', (_where, text) => {
    expect(text).not.toMatch(INTERNAL)
  })

  it('the anaemia alert names its source plainly', () => {
    const [anaemia] = evaluateAlerts({ 'taux-hemoglobine': 9 }, { pregnant: true })
    expect(anaemia.source).toBe('OMS (seuil grossesse 11 g/dL)')
  })
})
