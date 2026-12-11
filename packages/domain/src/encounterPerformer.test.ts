import { describe, expect, it } from 'vitest'
import type { EncounterPerformer, EncounterRole } from './entities'
import {
  ENCOUNTER_ROLE_FHIR,
  defaultPerformers,
  performerProblems,
  primaryPerformer,
  primaryPerformerId,
} from './encounterPerformer'

/** Responsible clinician is derivable; every shape mistake is reported, not thrown. */

const perf = (practitionerId: string, role: EncounterRole): EncounterPerformer => ({
  practitionerId,
  role,
})

describe('primaryPerformer', () => {
  it('returns the sole primary performer', () => {
    const performers = [perf('u1', 'primary'), perf('u2', 'assisting')]
    expect(primaryPerformer({ performers })?.practitionerId).toBe('u1')
    expect(primaryPerformerId({ performers })).toBe('u1')
  })

  it('is undefined when nobody is recorded', () => {
    expect(primaryPerformer({})).toBeUndefined()
    expect(primaryPerformerId({ performers: [] })).toBeUndefined()
  })

  it('is undefined when no performer holds the primary role', () => {
    expect(primaryPerformerId({ performers: [perf('u2', 'assisting')] })).toBeUndefined()
  })
})

describe('defaultPerformers', () => {
  it('makes the acting user the sole primary performer', () => {
    expect(defaultPerformers('u1')).toEqual([{ practitionerId: 'u1', role: 'primary' }])
    expect(performerProblems(defaultPerformers('u1'))).toEqual([])
  })
})

describe('performerProblems', () => {
  it('accepts a well-formed list', () => {
    expect(performerProblems([perf('u1', 'primary'), perf('u2', 'assisting')])).toEqual([])
  })

  it('flags an empty list', () => {
    expect(performerProblems([])).toEqual([{ kind: 'empty' }])
  })

  it('flags a list with no primary', () => {
    expect(performerProblems([perf('u1', 'assisting')])).toContainEqual({ kind: 'no-primary' })
  })

  it('flags two primaries with the offending ids', () => {
    const problems = performerProblems([perf('u1', 'primary'), perf('u2', 'primary')])
    expect(problems).toContainEqual({ kind: 'multiple-primary', practitionerIds: ['u1', 'u2'] })
  })

  it('flags the same provider listed twice', () => {
    const problems = performerProblems([perf('u1', 'primary'), perf('u1', 'assisting')])
    expect(problems).toContainEqual({ kind: 'duplicate-practitioner', practitionerId: 'u1' })
  })
})

describe('ENCOUNTER_ROLE_FHIR', () => {
  it('maps every role to a v3-ParticipationType code (primary = PPRF)', () => {
    const roles: EncounterRole[] = ['primary', 'assisting', 'supervising', 'clerk']
    for (const r of roles) {
      expect(ENCOUNTER_ROLE_FHIR[r].code).toMatch(/^[A-Z]{4}$/)
      expect(ENCOUNTER_ROLE_FHIR[r].display).toBeTruthy()
    }
    expect(ENCOUNTER_ROLE_FHIR.primary.code).toBe('PPRF')
  })
})
