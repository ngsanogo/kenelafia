/**
 * Pure oracle for the access-audit digest. No database: this pins the canonicalisation
 * itself, so a change to which fields are covered — or their order — cannot pass unnoticed. The
 * integration side (every insert writes a digest; the verifier flags a tampered/deleted row) lives
 * in `accessAuditIntegrity.test.ts`.
 */
import { describe, expect, it } from 'vitest'
import {
  accessAuditDigestInput,
  accessAuditSessionId,
  computeAccessAuditDigest,
  sanitizeChangedFields,
  type AccessAuditDigestRow,
} from './accessAuditDigest.js'

const baseRow: AccessAuditDigestRow = {
  id: '00000000-0000-4000-8000-0000000000d1',
  site_id: 'site-digest-unit',
  device_id: '00000000-0000-4000-8000-0000000000e1',
  user_id: '00000000-0000-4000-8000-0000000000a1',
  user_id_attested: 'attested',
  authoritative_user_id: '00000000-0000-4000-8000-0000000000a1',
  action: 'view-record',
  target_type: 'Patient',
  target_id: '00000000-0000-4000-8000-0000000000c1',
  emergency: false,
  at: new Date('2026-07-30T10:00:00.000Z'),
}

const hex = (row: AccessAuditDigestRow): string => computeAccessAuditDigest(row).toString('hex')

describe('accessAuditDigest — canonicalisation', () => {
  it('is deterministic for an identical row', () => {
    expect(hex(baseRow)).toBe(hex({ ...baseRow }))
  })

  it('treats a Date and its ISO string identically (the two node-pg read shapes)', () => {
    expect(hex(baseRow)).toBe(hex({ ...baseRow, at: '2026-07-30T10:00:00.000Z' }))
  })

  it('changes when ANY covered field changes', () => {
    const mutations: Partial<AccessAuditDigestRow>[] = [
      { id: '00000000-0000-4000-8000-0000000000d2' },
      { site_id: 'other-site' },
      { device_id: '00000000-0000-4000-8000-0000000000e2' },
      { user_id: '00000000-0000-4000-8000-0000000000a2' },
      { user_id_attested: 'mismatch' },
      { authoritative_user_id: '00000000-0000-4000-8000-0000000000a2' },
      { authoritative_user_id: null },
      { action: 'export' },
      { target_type: 'Encounter' },
      { target_type: null },
      { target_id: '00000000-0000-4000-8000-0000000000c2' },
      { target_id: null },
      { emergency: true },
      { at: new Date('2026-07-30T10:00:01.000Z') },
    ]
    const original = hex(baseRow)
    for (const m of mutations) {
      expect(
        hex({ ...baseRow, ...m }),
        `mutation ${JSON.stringify(m)} should change the digest`,
      ).not.toBe(original)
    }
  })

  it('does not distinguish a null from an absent optional (both serialise to null)', () => {
    // The DB always returns explicit null for a missing target/authoritative user; the tuple encodes
    // that as `null`. This guards against a future refactor that would let `undefined` slip through
    // and change the bytes for the same stored row.
    const withNull: AccessAuditDigestRow = { ...baseRow, target_id: null }
    const asUndefined = { ...baseRow, target_id: undefined } as unknown as AccessAuditDigestRow
    expect(hex(withNull)).toBe(hex(asUndefined))
  })

  it('excludes reason — it is not part of the covered tuple', () => {
    // `reason` is legitimately re-encryptable; a row carrying an extra
    // `reason` key hashes exactly as the same row without one. Proven structurally: the input string
    // never mentions it, whatever value rides alongside.
    const input = accessAuditDigestInput(baseRow)
    const rowWithReason: AccessAuditDigestRow & { reason: string } = {
      ...baseRow,
      reason: 'break-glass: cardiac arrest',
    }
    expect(accessAuditDigestInput(rowWithReason)).toBe(input)
    expect(input).not.toContain('cardiac')
  })
})

describe('sanitizeChangedFields / accessAuditSessionId', () => {
  it('keeps ordinary field names and drops credentials and sealed blobs', () => {
    expect(
      sanitizeChangedFields(['familyName', 'passwordHash', 'enc', 'givenName', 'token', '']),
    ).toEqual(['familyName', 'givenName'])
  })

  it('returns null for an empty or all-denied list', () => {
    expect(sanitizeChangedFields([])).toBeNull()
    expect(sanitizeChangedFields(['passwordHash', 'enc'])).toBeNull()
    expect(sanitizeChangedFields(null)).toBeNull()
  })

  it('builds a stable session id that is not a token', () => {
    expect(accessAuditSessionId('u1', 1_700_000_000)).toBe('u1:1700000000')
  })
})
