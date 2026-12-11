import { afterEach, describe, expect, it, vi } from 'vitest'
import { logFailure, warnFailure } from './consoleSafe'

/** Pins that production logs only scope + bucketed name; development keeps the full object. */

/** Synthetic patient (the health-data rules: never real data, even in tests). */
const PHI = {
  family: 'Traoré',
  given: 'Awa',
  entityId: '3f2a1b9c-0d4e-4f6a-8b1c-2d3e4f5a6b7c',
}

/** Exactly the shape this repository throws: identifiers interpolated into the message. */
class SealedRecordLockedError extends Error {
  constructor() {
    super(`Record ${PHI.entityId} for ${PHI.family} ${PHI.given} is sealed`)
    this.name = 'SealedRecordLockedError'
  }
}

/** Everything the console was handed, as one string — nothing is inspected selectively. */
function everythingLogged(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls.map((call) => call.map((arg) => String(arg)).join(' ')).join('\n')
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('consoleSafe — production', () => {
  it('logFailure prints the scope and the bucketed name, never the message', () => {
    vi.stubEnv('DEV', false)
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    logFailure('patient.exportFhir', new SealedRecordLockedError(), 'a component stack')

    const logged = everythingLogged(spy)
    expect(logged).toContain('patient.exportFhir')
    expect(logged).toContain('SealedRecordLockedError')
    expect(logged).not.toContain(PHI.family)
    expect(logged).not.toContain(PHI.given)
    expect(logged).not.toContain(PHI.entityId)
    // `detail` is development-only and must not be formatted into the production line either.
    expect(logged).not.toContain('a component stack')
  })

  it('warnFailure obeys the same contract', () => {
    vi.stubEnv('DEV', false)
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    warnFailure('quiet.patient.allergyBadge', new SealedRecordLockedError())

    const logged = everythingLogged(spy)
    expect(logged).toContain('quiet.patient.allergyBadge')
    expect(logged).not.toContain(PHI.entityId)
  })

  it('collapses an unknown exception name to `Other` rather than trusting it', () => {
    vi.stubEnv('DEV', false)
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    // PHI in the NAME itself — the case a naive sanitizer waves through.
    const named = new Error('boom')
    named.name = `TraoreAwa${PHI.entityId}NotFoundError`
    logFailure('repo.read', named)

    const logged = everythingLogged(spy)
    expect(logged).toContain('Other')
    expect(logged).not.toContain(PHI.entityId)
  })

  it('survives a non-Error throw', () => {
    vi.stubEnv('DEV', false)
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    logFailure('sync.push', { secret: PHI.entityId })

    const logged = everythingLogged(spy)
    expect(logged).toContain('sync.push')
    expect(logged).not.toContain(PHI.entityId)
  })
})

describe('consoleSafe — development', () => {
  it('keeps the whole object, because debugging must not get harder', () => {
    vi.stubEnv('DEV', true)
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const err = new SealedRecordLockedError()
    logFailure('patient.exportFhir', err, 'a component stack')

    // Passed as an OBJECT, not stringified: devtools must still expand it.
    expect(spy).toHaveBeenCalledWith('[patient.exportFhir]', err, 'a component stack')
  })
})
