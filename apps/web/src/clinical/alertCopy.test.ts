import { describe, expect, it } from 'vitest'
import type { Alert } from './alerts'
import { resolveAlertSource } from './alertCopy'

const alert = (source: string): Alert => ({
  conceptCode: 'x',
  level: 'info',
  contentVersion: 'test',
  source,
})

describe('resolveAlertSource', () => {
  it('strips the "to validate" provenance a pack still carries', () => {
    expect(resolveAlertSource(alert('WHO ANC — à valider par un clinicien'))).toBe('WHO ANC')
    expect(resolveAlertSource(alert('Guide — to validate later'))).toBe('Guide')
    expect(resolveAlertSource(alert('Liste du projet, à valider'))).toBe('Liste du projet')
    expect(resolveAlertSource(alert('Liste du projet, à valider par un clinicien'))).toBe(
      'Liste du projet par un clinicien',
    )
    expect(resolveAlertSource(alert('Pack (à valider)'))).toBe('Pack')
    expect(resolveAlertSource(alert('Pack (à valider) extra'))).toBe('Pack extra')
    expect(resolveAlertSource(alert('Ready source'))).toBe('Ready source')
  })
})
