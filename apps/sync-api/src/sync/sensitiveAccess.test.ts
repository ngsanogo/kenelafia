import { describe, expect, it } from 'vitest'
import { mayReadSensitiveClinical, projectPulledPayload } from './sensitiveAccess.js'

const SENSITIVE = '00000000-0000-4000-8000-0000000000aa'

describe('mayReadSensitiveClinical', () => {
  it('follows the role, then subtracts a revoke', () => {
    expect(mayReadSensitiveClinical('Physician', null)).toBe(true)
    expect(mayReadSensitiveClinical('TechnicalSupport', null)).toBe(false)
    expect(
      mayReadSensitiveClinical('Physician', { grant: [], revoke: ['clinical:read:sensitive'] }),
    ).toBe(false)
    expect(mayReadSensitiveClinical(null, null)).toBe(false)
  })
})

describe('projectPulledPayload', () => {
  const observation = {
    id: '00000000-0000-4000-8000-0000000000bb',
    kind: 'Observation',
    encounterId: SENSITIVE,
    code: 'secret-note',
    enc: { v: 1, iv: 'iv', ct: 'ct', alg: 'AES-GCM' },
  }

  it.each([false, true])(
    'withholds a row tied to a sensitive encounter when the caller may not read it (merged: %s)',
    (merged) => {
      const out = projectPulledPayload('Observation', observation, {
        maySensitive: false,
        sensitiveEncounterIds: new Set([SENSITIVE]),
        merged,
      })
      expect(out.enc).toBeUndefined()
      expect(out.code).toBeUndefined()
      expect(JSON.stringify(out)).not.toContain('secret-note')
      expect(out.encounterId).toBe(SENSITIVE)
      expect(out.id).toBe(observation.id)
    },
  )

  it('keeps the seal for a caller who may read sensitive visits', () => {
    const out = projectPulledPayload('Observation', observation, {
      maySensitive: true,
      sensitiveEncounterIds: new Set([SENSITIVE]),
      merged: false,
    })
    expect(out.enc).toEqual(observation.enc)
    expect(out.code).toBeUndefined()
  })

  it('sends what the server merged to a workstation that seals it', () => {
    const complete = { ...observation, fieldMeta: { code: {}, encounterId: {} } }
    const out = projectPulledPayload('Observation', complete, {
      maySensitive: true,
      sensitiveEncounterIds: new Set([SENSITIVE]),
      merged: true,
    })
    expect(out.code).toBe('secret-note')
    expect(out.enc).toBeUndefined()
  })

  it.each([
    ['lacks a protected field that was written', { code: {}, value: {} }],
    ['knows of no protected field', { encounterId: {} }],
    ['has no field history', undefined],
  ])('keeps the envelope when the server %s', (_case, fieldMeta) => {
    const out = projectPulledPayload(
      'Observation',
      { ...observation, fieldMeta },
      { maySensitive: true, sensitiveEncounterIds: new Set([SENSITIVE]), merged: true },
    )
    expect(out.enc).toEqual(observation.enc)
    expect(out.code).toBe('secret-note')
  })

  it('leaves a row that names no sensitive encounter', () => {
    const out = projectPulledPayload(
      'Observation',
      { ...observation, encounterId: '00000000-0000-4000-8000-0000000000cc' },
      { maySensitive: false, sensitiveEncounterIds: new Set([SENSITIVE]), merged: false },
    )
    expect(out.enc).toEqual(observation.enc)
  })
})
