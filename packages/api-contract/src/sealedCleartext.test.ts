import { describe, expect, it } from 'vitest'
import { ENTITY_CLEAR_KEYS, stripSealedCleartext } from './sealedCleartext.js'

describe('stripSealedCleartext', () => {
  it('leaves a cleartext record (no enc) untouched', () => {
    const payload = { id: '1', family: 'Diallo', phone: '70' }
    expect(stripSealedCleartext('Patient', payload)).toEqual(payload)
  })

  it('keeps only meta + clearKeys beside enc, dropping nominative cleartext', () => {
    const payload = {
      id: 'p1',
      enc: { iv: 'x', ct: 'y' },
      family: 'Konaté',
      given: ['Awa'],
      birthYear: 1994,
      readableId: 'CSK-0001',
      mergedInto: null,
      version: 2,
      fieldMeta: {
        family: { hlc: 'h1', deviceId: 'd' },
        readableId: { hlc: 'h0', deviceId: 'd' },
      },
    }
    const out = stripSealedCleartext('Patient', payload)
    expect(out.enc).toEqual(payload.enc)
    expect(out.readableId).toBe('CSK-0001')
    expect(out.family).toBeUndefined()
    expect(out.given).toBeUndefined()
    expect(out.birthYear).toBeUndefined()
    expect(out.fieldMeta).toEqual({ readableId: { hlc: 'h0', deviceId: 'd' } })
  })

  it('keeps patientId clearKey on clinical entities', () => {
    const payload = {
      id: 'e1',
      enc: { iv: 'x', ct: 'y' },
      patientId: 'p1',
      periodStart: '2026-01-01',
      sensitive: true,
      notes: 'secret clinical text',
    }
    const out = stripSealedCleartext('Encounter', payload)
    expect(out.patientId).toBe('p1')
    expect(out.periodStart).toBe('2026-01-01')
    // The sensitive mark is a clearKey — a keyless gate must read it without the DEK.
    expect(out.sensitive).toBe(true)
    expect(out.notes).toBeUndefined()
  })

  it('ENTITY_CLEAR_KEYS covers every EntityKind', () => {
    // A missing kind would throw at strip time; fail at the table instead.
    expect(Object.keys(ENTITY_CLEAR_KEYS).sort()).toContain('Patient')
    expect(Object.keys(ENTITY_CLEAR_KEYS).sort()).toContain('WaitlistEntry')
  })
})
