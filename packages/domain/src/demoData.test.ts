import { describe, expect, it } from 'vitest'
import {
  bulkPatientSeed,
  DEMO_MARKER,
  DEMO_PATIENTS,
  DEMO_SEED_VERSION,
  demoSeedVersionFromNotes,
} from './demoData'

/** No number of Mali's eight-digit plan begins with 0: `+223 00 …` belongs to nobody. */
const NOBODY_HOLDS = /^\+223 00( \d{2}){3}$/

describe('demo patients', () => {
  it('carry phone numbers that no real person can hold', () => {
    const phones = DEMO_PATIENTS.map((p) => p.phone).filter((p): p is string => p !== undefined)
    expect(phones.length).toBeGreaterThan(0)
    for (const phone of phones) expect(phone).toMatch(NOBODY_HOLDS)
    for (let i = 0; i < 500; i++) expect(bulkPatientSeed(i).phone).toMatch(NOBODY_HOLDS)
  })

  it('reads the seed version from the admin-notes marker', () => {
    expect(demoSeedVersionFromNotes(DEMO_MARKER)).toBe(DEMO_SEED_VERSION)
    expect(demoSeedVersionFromNotes('seed:11 — synthetic')).toBe(11)
    expect(demoSeedVersionFromNotes('DÉMO — vieux')).toBe(0)
    expect(demoSeedVersionFromNotes(undefined)).toBe(0)
  })
})
