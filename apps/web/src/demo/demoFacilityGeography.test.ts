import { describe, expect, it } from 'vitest'
import { DEMO_FACILITIES } from './config'

describe('demo facility geography', () => {
  it('matches the Bamako home chip and .env.demo (not a placeholder Demo city)', () => {
    // Sabotage oracle: city "Demo" made GET /directory?city=Bamako miss the only bookable cabinet.
    const cdb = DEMO_FACILITIES.find((f) => f.id === 'cdb')
    expect(cdb).toBeDefined()
    expect(cdb!.city).toBe('Bamako')
    expect(cdb!.city.toLowerCase()).not.toBe('demo')
    expect(cdb!.address).toMatch(/Hamdallaye/i)
    // A number nobody holds: no number of Mali's plan begins with 0 after the country code.
    expect(cdb!.phone).toMatch(/^\+223 00 /)
  })
})
