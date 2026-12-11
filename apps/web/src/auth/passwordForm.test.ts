import { describe, expect, it } from 'vitest'
import { passwordValidationMessage } from './passwordForm'

describe('passwordValidationMessage', () => {
  it('rejects mismatching confirmation', () => {
    expect(passwordValidationMessage('SecurePass2024!', 'OtherPass24')).not.toBeNull()
  })

  it('accepts matching strong passwords', () => {
    expect(passwordValidationMessage('SecurePass2024!', 'SecurePass2024!')).toBeNull()
  })
})
