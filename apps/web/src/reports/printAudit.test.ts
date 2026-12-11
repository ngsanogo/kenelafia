import { describe, expect, it } from 'vitest'
import { printAccessEvent } from './printAudit'

describe('printAccessEvent', () => {
  it('says what was printed and whose record it is about, by id alone', () => {
    expect(printAccessEvent('receipt', { patientId: 'p-1' })).toEqual({
      action: 'print',
      targetType: 'receipt',
      targetId: 'p-1',
    })
  })

  it('still says what was printed when it is about no record', () => {
    expect(printAccessEvent('register')).toEqual({
      action: 'print',
      targetType: 'register',
      targetId: undefined,
    })
  })
})
