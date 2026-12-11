import { describe, expect, it } from 'vitest'
import { stripForbiddenSyncFields, userChangeContainsForbiddenCredential } from './sanitize.js'

describe('stripForbiddenSyncFields', () => {
  it('strips passwordHash and lastSuccessfulLoginAt from a User payload', () => {
    const out = stripForbiddenSyncFields('User', {
      id: 'u1',
      name: 'Dr A',
      passwordHash: { hash: 'secret', salt: 's' },
      lastSuccessfulLoginAt: '2026-01-01T00:00:00.000Z',
    })
    expect(out).not.toHaveProperty('passwordHash')
    expect(out).not.toHaveProperty('lastSuccessfulLoginAt')
    expect(out.name).toBe('Dr A')
  })

  it('leaves the other entity types untouched', () => {
    const payload = { id: 'p1', familyName: 'Diallo' }
    expect(stripForbiddenSyncFields('Patient', payload)).toEqual(payload)
  })

  it('strips quantityOnHand from a StockItem payload (derived counter)', () => {
    const out = stripForbiddenSyncFields('StockItem', {
      id: 's1',
      label: 'Paracétamol',
      quantityOnHand: 9,
      fieldMeta: { quantityOnHand: { hlc: 'h', deviceId: 'd' }, label: { hlc: 'h', deviceId: 'd' } },
    })
    expect(out).not.toHaveProperty('quantityOnHand')
    expect(out.label).toBe('Paracétamol')
    expect(out.fieldMeta).toEqual({ label: { hlc: 'h', deviceId: 'd' } })
  })
})

describe('userChangeContainsForbiddenCredential', () => {
  it('detects passwordHash in either patch or changedFields', () => {
    expect(
      userChangeContainsForbiddenCredential({
        entityType: 'User',
        patch: { passwordHash: { hash: 'x' } },
        changedFields: ['name'],
      }),
    ).toBe(true)
    expect(
      userChangeContainsForbiddenCredential({
        entityType: 'User',
        patch: { name: 'A' },
        changedFields: ['passwordHash'],
      }),
    ).toBe(true)
    expect(
      userChangeContainsForbiddenCredential({
        entityType: 'Patient',
        patch: { passwordHash: 'x' },
        changedFields: ['passwordHash'],
      }),
    ).toBe(false)
  })
})
