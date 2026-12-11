import { describe, expect, it } from 'vitest'
import { isAcceptablePassword, passwordProblem } from './passwordPolicy'

describe('passwordPolicy', () => {
  it('accepts a strong password', () => {
    expect(passwordProblem('SecurePass2024!')).toBeNull()
    expect(isAcceptablePassword('SecurePass2024!')).toBe(true)
  })

  it('rejects too short', () => {
    expect(passwordProblem('Ab1')).toBe('too-short')
  })

  it('rejects missing letter', () => {
    expect(passwordProblem('123456789012')).toBe('no-letter')
  })

  it('rejects missing digit', () => {
    expect(passwordProblem('abcdefghABCD')).toBe('no-digit')
  })

  it('rejects blocklisted passwords', () => {
    expect(passwordProblem('password1')).toBe('too-short')
    expect(passwordProblem('kenelafia2024!')).toBe('trivial')
    expect(passwordProblem('Kenelafia24')).toBe('too-short')
    expect(passwordProblem('Kenelafia2024!')).toBe('trivial')
  })
})
