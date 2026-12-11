import { describe, expect, it } from 'vitest'
import {
  CPN_DAYS_FROM_LMP,
  cpnVitalsForRank,
  mgVitalsForVisit,
  paluVitalsForVisit,
  pediatricVitalsForVisit,
  spacedVisitDeltas,
} from './demoLongitudinal'

describe('demoLongitudinal — deterministic trajectories', () => {
  it('CPN: weight climbs 3 kg per rank; a severe CPN3 pins blood pressure/Hb at critical values', () => {
    const profile = {
      poidsStart: 62,
      taille: 165,
      taSysStart: 118,
      taDiaStart: 74,
      hbStart: 11.5,
      pathology: 'severe' as const,
    }
    expect(cpnVitalsForRank(1, profile).poids).toBe(62)
    expect(cpnVitalsForRank(2, profile).poids).toBe(65)
    expect(cpnVitalsForRank(3, profile).poids).toBe(68)
    const cpn3 = cpnVitalsForRank(3, profile)
    expect(cpn3['ta-systolique']).toBe(165)
    expect(cpn3['ta-diastolique']).toBe(112)
    expect(cpn3['taux-hemoglobine']).toBe(8.5)
  })

  it('MG: blood pressure rises or falls according to taTrend', () => {
    const base = {
      poidsStart: 70,
      taille: 168,
      taSysStart: 120,
      taDiaStart: 78,
      visitCount: 4,
    }
    const rising = mgVitalsForVisit({ ...base, visitIndex: 3, taTrend: 'rising' })
    const improving = mgVitalsForVisit({ ...base, visitIndex: 3, taTrend: 'improving' })
    expect(rising['ta-systolique'] as number).toBeGreaterThan(improving['ta-systolique'] as number)
  })

  it('malaria: fever resolving over 3 visits', () => {
    const base = { poids: 52, taille: 156 }
    expect(paluVitalsForVisit(0, base).temperature).toBeGreaterThan(39)
    expect(paluVitalsForVisit(2, base).temperature).toBeLessThan(37.5)
  })

  it('paediatrics: monotonic growth', () => {
    const base = { poidsStart: 10.2, tailleStart: 82, ageMonthsStart: 14, visitCount: 6 }
    const v0 = pediatricVitalsForVisit({ ...base, visitIndex: 0 })
    const v5 = pediatricVitalsForVisit({ ...base, visitIndex: 5 })
    expect(v5.poids as number).toBeGreaterThan(v0.poids as number)
    expect(v5.taille as number).toBeGreaterThan(v0.taille as number)
  })

  it('spacedVisitDeltas: even spacing up to lastDelta', () => {
    expect(spacedVisitDeltas(3, -10, 30)).toEqual([-40, -25, -10])
    expect(CPN_DAYS_FROM_LMP).toEqual([84, 182, 224, 266])
  })
})
