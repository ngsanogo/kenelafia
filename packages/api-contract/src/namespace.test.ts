import { describe, expect, it } from 'vitest'
import { NAMESPACE_ROOT } from './namespace'
import { problemType } from './problems'

describe('identifier namespace', () => {
  it('is the root ADR 0013 records, under a host the project controls', () => {
    // Every exported bundle and every error body carries names built on this value: moving it is a
    // change of the interoperability contract, made on purpose with its ADR, never by an edit here.
    expect(NAMESPACE_ROOT).toBe('https://ngsanogo.github.io/kenelafia')
  })

  it('roots the problem types', () => {
    expect(problemType('auth.invalid_credentials')).toBe(
      'https://ngsanogo.github.io/kenelafia/problems/auth-invalid-credentials',
    )
  })
})
