import { describe, expect, it } from 'vitest'
import { bulkPatientSeed, DEMO_PATIENTS } from './demoData'

/** No number of Mali's eight-digit plan begins with 0: `+223 00 …` belongs to nobody. */
const NOBODY_HOLDS = /^\+223 00( \d{2}){3}$/

describe('demo patients', () => {
  it('carry phone numbers that no real person can hold', () => {
    const phones = DEMO_PATIENTS.map((p) => p.phone).filter((p): p is string => p !== undefined)
    expect(phones.length).toBeGreaterThan(0)
    for (const phone of phones) expect(phone).toMatch(NOBODY_HOLDS)
    for (let i = 0; i < 500; i++) expect(bulkPatientSeed(i).phone).toMatch(NOBODY_HOLDS)
  })
})
