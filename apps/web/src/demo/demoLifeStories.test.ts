import { describe, expect, it } from 'vitest'
import { bulkPatientSeed } from '@kenelafia/domain/demoData'
import {
  DEMO_TIMELINE_DAYS,
  allArchetypesCovered,
  planLifeStory,
  plannedVisitCount,
} from './demoLifeStories'

/** Sample size that covers every life-story archetype. */
const PROCEDURAL_PLAN_SAMPLE = 87

describe('demoLifeStories — 20-year life plans', () => {
  it('87 procedural plans cover every archetype', () => {
    const plans = Array.from({ length: PROCEDURAL_PLAN_SAMPLE }, (_, i) =>
      planLifeStory(i, bulkPatientSeed(i)),
    )
    expect(allArchetypesCovered(plans)).toBe(true)
  })

  it('every plan stays inside the 20-year window', () => {
    const floor = -DEMO_TIMELINE_DAYS + 30
    const plans = Array.from({ length: 30 }, (_, i) => planLifeStory(i, bulkPatientSeed(i)))
    const events = plans.flatMap((p) => p.events)
    const pregnancies = events.filter((e) => e.type === 'pregnancy')
    const series = events.filter((e) => e.type === 'mg_series')

    // Non-empty so the window checks are not vacuously true.
    expect(pregnancies.length).toBeGreaterThan(0)
    expect(series.length).toBeGreaterThan(0)

    expect(pregnancies.filter((e) => e.lmpDelta < floor)).toEqual([])
    expect(series.filter((e) => e.lastDelta - e.spanDays < floor)).toEqual([])
  })

  it('rich clinical volume (≥ 10 planned visits on average)', () => {
    let total = 0
    for (let i = 0; i < PROCEDURAL_PLAN_SAMPLE; i++) {
      total += plannedVisitCount(planLifeStory(i, bulkPatientSeed(i)))
    }
    expect(total / PROCEDURAL_PLAN_SAMPLE).toBeGreaterThan(15)
  })
})
