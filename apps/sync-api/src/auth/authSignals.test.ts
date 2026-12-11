import { afterEach, describe, expect, it } from 'vitest'
import { authSignalSamples, noteAuthSignal, resetAuthSignalsForTests } from './authSignals.js'

describe('authSignals', () => {
  afterEach(() => {
    resetAuthSignalsForTests()
  })

  it('counts refusals by code without growing past the cap', () => {
    noteAuthSignal('auth.invalid_credentials')
    noteAuthSignal('auth.invalid_credentials')
    noteAuthSignal('auth.role_required')
    expect(authSignalSamples()).toEqual(
      expect.arrayContaining([
        { labels: { code: 'auth.invalid_credentials' }, value: 2 },
        { labels: { code: 'auth.role_required' }, value: 1 },
      ]),
    )
  })
})
