import { describe, expect, it } from 'vitest'
import { closingSuggestions } from './closingSuggestions'
import { DERIVATION_RULE } from './derivation'
import type { Alert } from './alerts'

/**
 * Pins that a suggested value is always stamped with the rule that produced it, so a derived risk
 * level is never stored as if a midwife had typed it.
 */

const criticalAlert: Alert = {
  conceptCode: 'ta-systolique',
  level: 'critical',
  message: 'TA élevée',
  source: 'test',
  contentVersion: 'test',
}

const site = { cpnSchedule: 'FANC4' as const }
const pregnancy = { lmp: '2026-01-01' }

describe('values the system fills in when closing a visit', () => {
  it('suggests nothing outside the CPN program', () => {
    const r = closingSuggestions({
      programId: 'general-medicine',
      values: {},
      alerts: [criticalAlert],
      pregnancy,
      site,
      visitCode: 'CPN1',
    })
    expect(r.values).toEqual({})
    expect(r.provenance.size).toBe(0)
  })

  it('stamps a suggested risk level with the rule that produced it', () => {
    const r = closingSuggestions({
      programId: 'cpn',
      values: {},
      alerts: [criticalAlert],
      pregnancy,
      site,
      visitCode: 'CPN1',
    })
    expect(r.values['niveau-risque']).toBeTruthy()
    const p = r.provenance.get('niveau-risque')
    expect(p?.rule).toBe(DERIVATION_RULE.cpnRiskLevel)
    expect(p?.contentHash).toBeTruthy()
  })

  it('never overwrites what the clinician answered', () => {
    const r = closingSuggestions({
      programId: 'cpn',
      values: { 'niveau-risque': 'FAIBLE', 'date-prochaine-cpn': '2026-05-05' },
      alerts: [criticalAlert],
      pregnancy,
      site,
      visitCode: 'CPN1',
    })
    // A human judgement outranks the suggestion, and nothing is stamped over it.
    expect(r.values['niveau-risque']).toBeUndefined()
    expect(r.values['date-prochaine-cpn']).toBeUndefined()
    expect(r.provenance.size).toBe(0)
  })

  it('records WHICH calendar produced the next-visit date', () => {
    // The two calendars do not even share visit codes (FANC4: CPN1…CPN4, WHO8: C1…C8), so the
    // calendar AND the visit code are both needed to replay the derivation.
    const fanc = closingSuggestions({
      programId: 'cpn',
      values: {},
      alerts: [],
      pregnancy,
      site: { cpnSchedule: 'FANC4' },
      visitCode: 'CPN1',
    })
    const who = closingSuggestions({
      programId: 'cpn',
      values: {},
      alerts: [],
      pregnancy,
      site: { cpnSchedule: 'WHO8' },
      visitCode: 'C1',
    })
    expect(fanc.provenance.get('date-prochaine-cpn')?.params).toEqual({
      schedule: 'FANC4',
      visitCode: 'CPN1',
    })
    expect(who.provenance.get('date-prochaine-cpn')?.params).toEqual({
      schedule: 'WHO8',
      visitCode: 'C1',
    })
    // Same pack, same LMP, first visit of each calendar — different next dates (26 SA vs 20 SA).
    // Exactly why the calendar has to be recorded alongside the value.
    expect(fanc.values['date-prochaine-cpn']).not.toBe(who.values['date-prochaine-cpn'])
  })

  it('suggests no date when the visit code is unknown to the site calendar', () => {
    // A FANC4 code under a WHO8 calendar finds no "next" entry — the suggestion must stay silent
    // rather than invent a date.
    const r = closingSuggestions({
      programId: 'cpn',
      values: {},
      alerts: [],
      pregnancy,
      site: { cpnSchedule: 'WHO8' },
      visitCode: 'CPN1',
    })
    expect(r.values['date-prochaine-cpn']).toBeUndefined()
    expect(r.provenance.get('date-prochaine-cpn')).toBeUndefined()
  })

  it('suggests no date when the pregnancy has no LMP to compute from', () => {
    const r = closingSuggestions({
      programId: 'cpn',
      values: {},
      alerts: [],
      pregnancy: {},
      site,
      visitCode: 'CPN1',
    })
    expect(r.values['date-prochaine-cpn']).toBeUndefined()
  })

  it('every suggested value carries a recipe (no unstamped write can reach the repository)', () => {
    const r = closingSuggestions({
      programId: 'cpn',
      values: {},
      alerts: [criticalAlert],
      pregnancy,
      site,
      visitCode: 'CPN1',
    })
    expect(Object.keys(r.values).length).toBeGreaterThan(0)
    for (const code of Object.keys(r.values)) {
      expect(r.provenance.get(code)).toBeDefined()
    }
  })
})
