import { describe, expect, it } from 'vitest'
import {
  applyChange,
  HLC_NODE_PATTERN,
  hlcNewer,
  isAdoptableWireHlc,
  isWellFormedHlc,
  mergePayloadFieldAware,
  mergeSealedPayload,
  outcomeToAck,
} from './merge.js'
import { validateDataFeedCursor, validateSinceHlc } from './validation.js'
import type { WireChange } from './types.js'

describe('hlcNewer', () => {
  it('orders fixed-width HLCs lexicographically', () => {
    expect(hlcNewer('000000000000002:00001:dev-b', '000000000000001:00099:dev-a')).toBe(true)
    expect(hlcNewer('000000000000001:00099:dev-a', '000000000000002:00001:dev-b')).toBe(false)
  })
})

describe('isAdoptableWireHlc (#335)', () => {
  const NOW = 1_750_000_000_000 // ~2025-06-15

  it('accepts a well-formed, present-or-past HLC', () => {
    expect(isAdoptableWireHlc('001750000000000:00000:dev-a', NOW)).toBe(true)
    expect(isAdoptableWireHlc('000000000000001:00000:dev-a', NOW)).toBe(true)
    // Within the future skew (a timezone offset / small drift) is still fine.
    expect(isAdoptableWireHlc('001750086000000:00000:dev-a', NOW)).toBe(true)
  })

  it('rejects an implausibly-future HLC (a peer whose RTC restarted in the future)', () => {
    expect(isAdoptableWireHlc('999999999999999:99999:dev-x', NOW)).toBe(false)
    // Just beyond the 2-day skew.
    expect(isAdoptableWireHlc('001750500000000:00000:dev-x', NOW)).toBe(false)
  })

  it('rejects a MALFORMED HLC that would sort above every legitimate stamp', () => {
    // The dangerous one: numerically in the past, so a future-bound alone never catches it, yet
    // "9:0:dev" > "999999999999999:..." lexicographically (':' > '9'), so it wins every LWW race.
    // Comparing two literals IS the point: this line is the hazard spelled out, so a reader sees the
    // ordering that makes a malformed HLC win every LWW race without having to run anything.
    // eslint-disable-next-line no-constant-binary-expression -- see above
    expect('9:0:dev-y' > '999999999999999:99999:dev-x').toBe(true) // the hazard, spelled out
    expect(isAdoptableWireHlc('9:0:dev-y', NOW)).toBe(false)
    expect(isAdoptableWireHlc('1750000000000:0:dev', NOW)).toBe(false) // 13-digit millis, 1-digit counter
    expect(isAdoptableWireHlc('00000000000000:00000:dev', NOW)).toBe(false) // 14-digit millis
    expect(isAdoptableWireHlc('', NOW)).toBe(false)
    expect(isAdoptableWireHlc('not-an-hlc', NOW)).toBe(false)
  })
})

/**
 * One grammar at every door: the push gate and the pull must agree on what node characters are
 * allowed, or a stamp can be stored then refused back as `nextSinceHlc`, stalling that entity
 * type's pull for every workstation. A stamp is adoptable exactly when it is a valid pull cursor
 * and a valid warehouse cursor.
 */
describe('isWellFormedHlc — the grammar every side shares', () => {
  const NOW = 1_750_000_000_000
  const accepted = [
    '001750000000000:00000:2f9c1c2e-4b9b-4f7d-9a62-8d5f1b2c3d4e',
    '001750000000000:00001:server',
    '000000000000001:00000:dev_a-1',
  ]
  const refused = [
    '001750000000000:00000:dev:a', // a colon inside the node breaks the push/pull grammar match
    '001750000000000:00000:dev|a', // a pipe would re-cut the warehouse cursor
    '001750000000000:00000:', // no node
    '001750000000000:00000:dev a', // whitespace
    `001750000000000:00000:${'n'.repeat(65)}`, // longer than any id the product mints
  ]

  it.each(accepted)('accepts %s at the push gate, the pull cursor and the warehouse cursor', (hlc) => {
    expect(isWellFormedHlc(hlc)).toBe(true)
    expect(isAdoptableWireHlc(hlc, NOW)).toBe(true)
    expect(validateSinceHlc(hlc)).toEqual({ ok: true, value: hlc })
    expect(validateDataFeedCursor(hlc)).toEqual({ ok: true, value: 0 })
  })

  it.each(refused)('refuses %s at every one of them', (hlc) => {
    expect(isWellFormedHlc(hlc)).toBe(false)
    expect(isAdoptableWireHlc(hlc, NOW)).toBe(false)
    expect(validateSinceHlc(hlc).ok).toBe(false)
    expect(validateDataFeedCursor(hlc).ok).toBe(false)
  })

  it('names the node grammar it checks', () => {
    expect(HLC_NODE_PATTERN.test('server')).toBe(true)
    expect(HLC_NODE_PATTERN.test('a:b')).toBe(false)
    expect(isWellFormedHlc(42)).toBe(false)
  })
})

/** Shared wire-change fixture — one construction path for every suite in this file. */
const baseChange = (over: Partial<WireChange>): WireChange => ({
  changeId: 'c1',
  entityType: 'Patient',
  entityId: 'p1',
  category: 'demographic',
  op: 'create',
  version: 1,
  baseVersion: null,
  hlc: '000000000000001:00001:dev-a',
  deviceId: 'dev-a',
  siteId: 'site-1',
  authorId: '00000000-0000-4000-8000-0000000000d1',
  wallClock: '2026-07-05T00:00:00Z',
  changedFields: ['familyName'],
  patch: {
    id: 'p1',
    kind: 'Patient',
    siteId: 'site-1',
    version: 1,
    updatedAtHlc: '000000000000001:00001:dev-a',
    deletedAt: null,
    familyName: 'Diallo',
  },
  ...over,
})

describe('applyChange', () => {
  it('create on an empty base → applied', () => {
    const r = applyChange({ existing: null, change: baseChange({}) })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.familyName).toBe('Diallo')
  })

  it('create with an older HLC → skipped', () => {
    const existing = {
      payload: baseChange({}).patch as never,
      updatedAtHlc: '000000000000010:00001:dev-b',
      version: 1,
    }
    const r = applyChange({ existing, change: baseChange({}) })
    expect(r.outcome).toBe('skipped')
  })

  it('update merges the patch when the HLC is newer', () => {
    const existing = {
      payload: { ...(baseChange({}).patch as object), phone: '111' } as never,
      updatedAtHlc: '000000000000001:00001:dev-a',
      version: 1,
    }
    const change = baseChange({
      op: 'update',
      version: 2,
      baseVersion: 1,
      hlc: '000000000000002:00001:dev-a',
      patch: {
        phone: '222',
        version: 2,
        updatedAtHlc: '000000000000002:00001:dev-a',
      },
    })
    const r = applyChange({ existing, change })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.phone).toBe('222')
    expect(r.next?.payload.familyName).toBe('Diallo')
  })

  it('update with no base → review', () => {
    const r = applyChange({
      existing: null,
      change: baseChange({ op: 'update', version: 2, baseVersion: 1, patch: { phone: '222' } }),
    })
    expect(r.outcome).toBe('review')
  })

  it('concurrent demographic update: field-by-field merge via fieldMeta', () => {
    const existing = {
      payload: {
        ...(baseChange({}).patch as object),
        familyName: 'Diallo',
        phone: '111',
        village: 'Kayes',
        fieldMeta: {
          familyName: { hlc: '000000000000001:00001:dev-a', deviceId: 'dev-a' },
          phone: { hlc: '000000000000001:00001:dev-a', deviceId: 'dev-a' },
          village: { hlc: '000000000000001:00001:dev-a', deviceId: 'dev-a' },
        },
      } as never,
      updatedAtHlc: '000000000000001:00001:dev-a',
      version: 1,
    }
    const change = baseChange({
      op: 'update',
      version: 2,
      baseVersion: 1,
      hlc: '000000000000002:00001:dev-b',
      changedFields: ['village'],
      patch: {
        village: 'Riverville',
        version: 2,
        updatedAtHlc: '000000000000002:00001:dev-b',
        fieldMeta: {
          village: { hlc: '000000000000002:00001:dev-b', deviceId: 'dev-b' },
        },
      },
    })
    const r = applyChange({ existing, change })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.familyName).toBe('Diallo')
    expect(r.next?.payload.phone).toBe('111')
    expect(r.next?.payload.village).toBe('Riverville')
  })

  it('fresh field on a stale entity: the field wins (never again lost then acked), without regressing the entity HLC', () => {
    // A stale entity HLC must not short-circuit to skipped: the fresh field would be LOST, then
    // acked (never retried).
    const existing = {
      payload: {
        id: 'p1',
        kind: 'Patient',
        siteId: 'site-1',
        version: 3,
        updatedAtHlc: '000000000000005:00001:dev-a',
        deletedAt: null,
        familyName: 'Traoré',
        village: 'Kayes',
        fieldMeta: {
          familyName: { hlc: '000000000000005:00001:dev-a', deviceId: 'dev-a' },
          village: { hlc: '000000000000001:00001:dev-a', deviceId: 'dev-a' },
        },
      } as never,
      updatedAtHlc: '000000000000005:00001:dev-a',
      version: 3,
    }
    const change = baseChange({
      op: 'update',
      version: 2,
      baseVersion: 1,
      hlc: '000000000000003:00001:dev-b', // stale ENTITY HLC (< 5)
      changedFields: ['village'],
      patch: {
        village: 'Riverville',
        version: 2,
        updatedAtHlc: '000000000000003:00001:dev-b',
        fieldMeta: { village: { hlc: '000000000000003:00001:dev-b', deviceId: 'dev-b' } }, // fresh field (> 1)
      },
    })
    const r = applyChange({ existing, change })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.village).toBe('Riverville')
    expect(r.next?.payload.familyName).toBe('Traoré')
    // The entity's HLC and version do NOT regress toward the stale patch.
    expect(r.next?.updatedAtHlc).toBe('000000000000005:00001:dev-a')
    expect(r.next?.payload.version).toBe(3)
  })

  it('genuinely stale update (no field is fresher) → skipped', () => {
    const existing = {
      payload: {
        id: 'p1',
        kind: 'Patient',
        siteId: 'site-1',
        version: 3,
        updatedAtHlc: '000000000000005:00001:dev-a',
        deletedAt: null,
        village: 'Kayes',
        fieldMeta: { village: { hlc: '000000000000004:00001:dev-a', deviceId: 'dev-a' } },
      } as never,
      updatedAtHlc: '000000000000005:00001:dev-a',
      version: 3,
    }
    const change = baseChange({
      op: 'update',
      version: 2,
      baseVersion: 1,
      hlc: '000000000000003:00001:dev-b',
      changedFields: ['village'],
      patch: {
        village: 'Riverville',
        version: 2,
        updatedAtHlc: '000000000000003:00001:dev-b',
        fieldMeta: { village: { hlc: '000000000000002:00001:dev-b', deviceId: 'dev-b' } }, // older than 4
      },
    })
    const r = applyChange({ existing, change })
    expect(r.outcome).toBe('skipped')
  })

  it('mergePayloadFieldAware: an older field does not overwrite a newer one', () => {
    const existing = {
      id: 'p1',
      kind: 'Patient',
      siteId: 'site-1',
      version: 2,
      updatedAtHlc: '000000000000003:00001:dev-a',
      deletedAt: null,
      village: 'Riverville',
      fieldMeta: {
        village: { hlc: '000000000000003:00001:dev-a', deviceId: 'dev-a' },
      },
    } as const
    const merged = mergePayloadFieldAware(
      existing,
      {
        village: 'Kayes',
        fieldMeta: { village: { hlc: '000000000000002:00001:dev-b', deviceId: 'dev-b' } },
      },
      '000000000000002:00001:dev-b',
    )
    expect(merged.village).toBe('Riverville')
  })
})

/**
 * Workstation A sets a field the record never had (stamp 5) and sends it late; meanwhile B edited
 * another field (stamp 6) and sent it first. The stored record has no clock for A's field, and the
 * record's own clock (6) is not that field's.
 */
describe('a field the stored record never had', () => {
  const T = (n: number, dev = 'dev-a') => `00000000000000${n}:00001:${dev}`
  const stored = (extra: Record<string, unknown> = {}, fm: Record<string, unknown> = {}) =>
    ({
      id: 'p1',
      kind: 'Patient',
      siteId: 'site-1',
      version: 3,
      updatedAtHlc: T(6, 'dev-b'),
      deletedAt: null,
      familyName: 'Diallo',
      city: 'Bamako',
      ...extra,
      fieldMeta: {
        familyName: { hlc: T(1), deviceId: 'dev-a' },
        city: { hlc: T(6, 'dev-b'), deviceId: 'dev-b' },
        ...fm,
      },
    }) as never
  const villageAt5 = {
    village: 'Kati',
    version: 2,
    updatedAtHlc: T(5),
    fieldMeta: { village: { hlc: T(5), deviceId: 'dev-a' } },
  }

  it('takes its first value even when another field was edited later elsewhere', () => {
    const r = applyChange({
      existing: { payload: stored(), updatedAtHlc: T(6, 'dev-b'), version: 3 },
      change: baseChange({
        op: 'update',
        version: 2,
        baseVersion: 1,
        hlc: T(5),
        changedFields: ['village'],
        patch: villageAt5,
      }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.village).toBe('Kati')
    expect(r.next?.payload.city).toBe('Bamako')
    expect(r.next?.payload.fieldMeta?.village?.hlc).toBe(T(5))
    // The record's clock does not go back to the late change.
    expect(r.next?.updatedAtHlc).toBe(T(6, 'dev-b'))
  })

  it('does the same on a sealed record', () => {
    const merged = mergeSealedPayload(
      stored({ enc: { v: 'B' } }),
      { ...villageAt5, enc: { v: 'A' } },
      T(5),
    )
    expect(merged?.payload.village).toBe('Kati')
    expect(merged?.payload.city).toBe('Bamako')
    // The envelope stays whole-record LWW: the late one does not replace the newer.
    expect(merged?.payload.enc).toEqual({ v: 'B' })
  })

  it('still compares a field the record carries without a clock of its own with the record clock', () => {
    const merged = mergePayloadFieldAware(stored({ village: 'Kayes' }), villageAt5, T(5))
    expect(merged.village).toBe('Kayes')
  })

  it('does not undo a later clear: a cleared field keeps its clock', () => {
    const merged = mergePayloadFieldAware(
      stored({}, { village: { hlc: T(6, 'dev-b'), deviceId: 'dev-b' } }),
      villageAt5,
      T(5),
    )
    expect(merged.village).toBeUndefined()
  })
})

/**
 * A `create` for an id the server already holds must merge like an `update`, never replace the row:
 * otherwise every protection of the update path is one `op` field away from being bypassed.
 */
describe('applyChange — a create for an id already stored', () => {
  const OLD = '000000000000005:00000:dev-a'
  const NEW = '000000000000009:00000:dev-b'
  const meta = (hlc: string, ...fields: string[]) =>
    Object.fromEntries(fields.map((f) => [f, { hlc, deviceId: hlc.slice(-5) }]))

  const storedRow = (payload: Record<string, unknown>) => ({
    payload: { siteId: 'site-1', version: 1, deletedAt: null, updatedAtHlc: OLD, ...payload } as never,
    updatedAtHlc: OLD,
    version: 1,
  })
  const replayedCreate = (entityType: WireChange['entityType'], patch: Record<string, unknown>) =>
    baseChange({ op: 'create', entityType, hlc: NEW, patch: { updatedAtHlc: NEW, ...patch } })

  it('does not rewrite an append-only fact, however new its clock', () => {
    const existing = storedRow({ id: 'o1', kind: 'Observation', code: 'temp', value: 37.2 })
    const r = applyChange({
      existing,
      change: replayedCreate('Observation', { id: 'o1', kind: 'Observation', code: 'temp', value: 41 }),
    })
    expect(r).toEqual({ outcome: 'review', reason: 'clinical_inplace_update' })
  })

  it('keeps the stored provenance and merges the fields that are newer', () => {
    const existing = storedRow({
      id: 'p1',
      kind: 'Patient',
      createdBy: 'nurse-honest',
      createdAt: '2026-01-01T00:00:00Z',
      familyName: 'Diallo',
    })
    const r = applyChange({
      existing,
      change: replayedCreate('Patient', {
        id: 'p1',
        kind: 'Patient',
        createdBy: 'attacker',
        createdAt: '2000-01-01T00:00:00Z',
        familyName: 'Traoré',
        fieldMeta: meta(NEW, 'createdBy', 'createdAt', 'familyName'),
      }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.familyName).toBe('Traoré')
    expect(r.next?.payload.createdBy).toBe('nurse-honest')
    expect(r.next?.payload.createdAt).toBe('2026-01-01T00:00:00Z')
  })

  it('cannot rewrite the frozen lines of an issued invoice', () => {
    const lines = [{ label: 'Consult', unitPriceXof: 2000, quantity: 1 }]
    const existing = storedRow({
      id: 'inv-1',
      kind: 'Invoice',
      status: 'issued',
      lines,
      notes: 'original',
    })
    const r = applyChange({
      existing,
      change: replayedCreate('Invoice', {
        id: 'inv-1',
        kind: 'Invoice',
        status: 'issued',
        lines: [{ label: 'FORGED', unitPriceXof: 1, quantity: 99 }],
        notes: 'corrected',
      }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.lines).toEqual(lines)
    expect(r.next?.payload.notes).toBe('corrected')
  })

  it('makes two offline creates of one deterministic id converge, whatever the arrival order', () => {
    const createFrom = (hlc: string, revoke: string[]) =>
      baseChange({
        op: 'create',
        entityType: 'UserPolicy',
        entityId: 'u1',
        hlc,
        patch: {
          id: 'u1',
          kind: 'UserPolicy',
          siteId: 'site-1',
          version: 1,
          updatedAtHlc: hlc,
          revoke,
          fieldMeta: meta(hlc, 'revoke'),
        },
      })
    const fromA = createFrom(OLD, ['billing:manage'])
    const fromB = createFrom(NEW, ['billing:reverse'])
    const replay = (first: WireChange, second: WireChange) => {
      const one = applyChange({ existing: null, change: first })
      if (one.outcome !== 'applied') throw new Error('first create must apply')
      const two = applyChange({ existing: one.next, change: second })
      return two.outcome === 'applied' ? two.next : one.next
    }
    const ab = replay(fromA, fromB)
    const ba = replay(fromB, fromA)
    expect(ab.payload.revoke).toEqual(['billing:reverse'])
    expect(ba.payload.revoke).toEqual(['billing:reverse'])
    expect(ab.updatedAtHlc).toBe(NEW)
    expect(ba.updatedAtHlc).toBe(NEW)
  })
})

/**
 * Identity and creation provenance are fixed at `create` and MUST NOT move on any later `update`.
 * Without this guard, the field-LWW loops would treat `createdBy`/`createdAt`/`siteId`/`id` as
 * ordinary mergeable fields, so a patch with a fresh `fieldMeta.<key>.hlc` (only bounded to +48h
 * skew by apply.ts) could overwrite the stored provenance — which then persists and the warehouse
 * feed serves as the record. An honest field in the SAME patch must still merge; only the identity
 * keys are refused.
 */
describe('identity/provenance are immutable on update', () => {
  const forgedProvenancePatch = {
    familyName: 'Traoré-corrected',
    createdBy: 'attacker',
    createdAt: '2000-01-01T00:00:00Z',
    siteId: 'other-site',
    id: 'other-id',
    fieldMeta: {
      familyName: { hlc: '000000000000009:00001:dev-b', deviceId: 'dev-b' },
      createdBy: { hlc: '000000000000009:00001:dev-b', deviceId: 'dev-b' },
      createdAt: { hlc: '000000000000009:00001:dev-b', deviceId: 'dev-b' },
      siteId: { hlc: '000000000000009:00001:dev-b', deviceId: 'dev-b' },
      id: { hlc: '000000000000009:00001:dev-b', deviceId: 'dev-b' },
    },
  }

  it('mergePayloadFieldAware refuses forged createdBy/createdAt/siteId/id, still merges the honest field', () => {
    const existing = {
      id: 'p1',
      kind: 'Patient',
      siteId: 'site-1',
      createdBy: 'nurse-honest',
      createdAt: '2026-01-01T00:00:00Z',
      version: 1,
      updatedAtHlc: '000000000000001:00001:dev-a',
      deletedAt: null,
      familyName: 'Traoré',
      fieldMeta: { familyName: { hlc: '000000000000001:00001:dev-a', deviceId: 'dev-a' } },
    } as never
    const merged = mergePayloadFieldAware(existing, forgedProvenancePatch, '000000000000009:00001:dev-b')
    expect(merged.familyName).toBe('Traoré-corrected') // honest field still wins
    expect(merged.createdBy).toBe('nurse-honest')
    expect(merged.createdAt).toBe('2026-01-01T00:00:00Z')
    expect(merged.siteId).toBe('site-1')
    expect(merged.id).toBe('p1')
  })

  it('mergeSealedPayload refuses forged identity/provenance on a sealed row too', () => {
    const existing = {
      id: 'p1',
      kind: 'Patient',
      siteId: 'site-1',
      createdBy: 'nurse-honest',
      createdAt: '2026-01-01T00:00:00Z',
      version: 1,
      updatedAtHlc: '000000000000001:00001:dev-a',
      deletedAt: null,
      familyName: 'Traoré',
      enc: { iv: 'iv', ct: 'ct' },
      fieldMeta: { familyName: { hlc: '000000000000001:00001:dev-a', deviceId: 'dev-a' } },
    } as never
    const result = mergeSealedPayload(existing, forgedProvenancePatch, '000000000000009:00001:dev-b')
    expect(result).not.toBeNull()
    expect(result!.payload.familyName).toBe('Traoré-corrected')
    expect(result!.payload.createdBy).toBe('nurse-honest')
    expect(result!.payload.createdAt).toBe('2026-01-01T00:00:00Z')
    expect(result!.payload.siteId).toBe('site-1')
    expect(result!.payload.id).toBe('p1')
  })
})

/**
 * THE ACK CONTRACT — `outcomeToAck` had ZERO test coverage, and 14 surviving mutants.
 *
 * An ack tells the workstation "the server has taken responsibility for this change; you may drop
 * it from your outbox". Getting `review` wrong in either direction is a data-loss bug, and it is
 * silent both ways:
 *   ack a reviewed change  → the workstation drops it, a human resolves nothing, the edit is GONE.
 *   refuse to ack a skipped one → the outbox never drains and the same change is pushed forever.
 * These expectations come from that meaning, not from reading the implementation.
 */
describe('outcomeToAck — what the workstation is allowed to forget', () => {
  it('acks the three outcomes the server has finished with', () => {
    expect(outcomeToAck('applied')).toBe(true) // stored
    expect(outcomeToAck('skipped')).toBe(true) // deliberately not stored; re-sending would loop
    expect(outcomeToAck('duplicate')).toBe(true) // already stored on an earlier push
  })

  it('never acks a change parked for human review', () => {
    // The single most important line of this contract: `review` means nobody has decided yet.
    expect(outcomeToAck('review')).toBe(false)
  })
})

describe('applyChange — delete', () => {
  const deletePatch = (hlc: string) => ({
    id: 'p1',
    kind: 'Patient',
    siteId: 'site-1',
    version: 2,
    updatedAtHlc: hlc,
    deletedAt: '2026-07-05T10:00:00Z',
    deletedBy: 'u-1',
    deleteReason: 'doublon',
    del: 1,
  })

  it('deleting what was never received is a no-op the workstation may forget', () => {
    const r = applyChange({
      existing: null,
      change: baseChange({ op: 'delete', patch: deletePatch('000000000000009:00001:dev-a') }),
    })
    expect(r).toEqual({ outcome: 'skipped', reason: 'already_absent' })
  })

  it('a delete older than the stored state does not resurrect the tombstone', () => {
    const existing = {
      payload: { ...baseChange({}).patch, familyName: 'Diallo' } as never,
      updatedAtHlc: '000000000000010:00001:dev-b',
      version: 3,
    }
    const r = applyChange({
      existing,
      change: baseChange({ op: 'delete', patch: deletePatch('000000000000002:00001:dev-a') }),
    })
    expect(r).toEqual({ outcome: 'skipped', reason: 'hlc_stale' })
  })

  it('a newer delete writes the tombstone AND keeps the record readable', () => {
    const existing = {
      payload: { ...baseChange({}).patch, familyName: 'Diallo', phone: '00 76 00 00' } as never,
      updatedAtHlc: '000000000000002:00001:dev-a',
      version: 1,
    }
    const r = applyChange({
      existing,
      change: baseChange({ op: 'delete', patch: deletePatch('000000000000020:00001:dev-b') }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.updatedAtHlc).toBe('000000000000020:00001:dev-b')
    expect(r.next?.version).toBe(2)
    // Tombstone written…
    expect(r.next?.payload.del).toBe(1)
    expect(r.next?.payload.deletedAt).toBe('2026-07-05T10:00:00Z')
    expect(r.next?.payload.deleteReason).toBe('doublon')
    // …and the clinical/demographic content survives it. A delete here is a soft delete: the
    // record must stay retrievable (append-only), so wiping the payload would be a bug
    // this assertion is here to catch.
    expect(r.next?.payload.familyName).toBe('Diallo')
    expect(r.next?.payload.phone).toBe('00 76 00 00')
  })
})

describe('applyChange — an op the server does not know', () => {
  it('parks it for review instead of guessing, and names the op', () => {
    const r = applyChange({
      existing: null,
      change: baseChange({ op: 'frobnicate' as never }),
    })
    expect(r.outcome).toBe('review')
    expect(r.reason).toBe('unknown_op:frobnicate')
    // And it must NOT be acked, or an op we failed to understand vanishes from the outbox.
    expect(outcomeToAck(r.outcome)).toBe(false)
  })
})

/**
 * APPEND-ONLY rows are not rewritten in place — and "append-only" means the four kinds listed in
 * `APPEND_ONLY_ENTITY_KINDS`, not "anything clinical".
 *
 * `category === 'clinical'` is the wrong key: it covers twelve entities, only one of which
 * (`Observation`) is genuinely append-only (the repository refuses `update()` on it). `Encounter`,
 * `ImagingOrder`, `Prescription`, `ClinicalReport`… all have a LIFECYCLE — signing an imaging
 * report, closing a consultation, dispensing a prescription, co-signing a report are all
 * `update`s, and keying on category would park every one of them with a non-retryable reason
 * instead of letting them merge.
 *
 * The rule keys on the entity instead, via the shared SSOT. Lifecycle entities carry `fieldMeta`,
 * so field-wise merge reconciles them without overwriting anything.
 */
describe('applyChange — append-only rows are not rewritten in place', () => {
  const clinicalUpdate = (over: Partial<WireChange> = {}) =>
    baseChange({
      op: 'update',
      category: 'clinical',
      entityType: 'Encounter',
      patch: { updatedAtHlc: '000000000000030:00001:dev-b', note: 'réécrit' },
      ...over,
    })

  /** Stored row for a given `kind` — the rule applies to the entity, so each case must be able to pick. */
  const storedOf = (kind: string) => ({
    payload: {
      id: 'p1',
      kind,
      updatedAtHlc: '000000000000002:00001:dev-a',
      note: 'original',
    } as never,
    updatedAtHlc: '000000000000002:00001:dev-a',
    version: 1,
  })

  const stored = storedOf('Encounter')

  it('an in-place update of an APPEND-ONLY row is parked, even when its HLC is the newest', () => {
    const r = applyChange({
      existing: storedOf('Observation'),
      change: clinicalUpdate({ entityType: 'Observation' }),
    })
    expect(r).toEqual({ outcome: 'review', reason: 'clinical_inplace_update' })
    // Freshness must not buy a bypass: this is the assertion that makes the rule a rule.
    expect(r.next).toBeUndefined()
  })

  it('Consent is append-only too — a refusal is never rewritten in place', () => {
    const r = applyChange({
      existing: storedOf('Consent'),
      change: clinicalUpdate({ entityType: 'Consent' }),
    })
    expect(r.outcome).toBe('review')
  })

  it('Payment is append-only — a reversal is a new row, never an edit', () => {
    const r = applyChange({
      existing: storedOf('Payment'),
      change: clinicalUpdate({ entityType: 'Payment', category: 'financial' }),
    })
    expect(r).toEqual({ outcome: 'review', reason: 'clinical_inplace_update' })
  })

  it('StockMovement is append-only — a counter is the journal, never an edit', () => {
    const r = applyChange({
      existing: storedOf('StockMovement'),
      change: clinicalUpdate({ entityType: 'StockMovement', category: 'inventory' }),
    })
    expect(r.outcome).toBe('review')
    expect(r.reason).toBe('clinical_inplace_update')
  })

  /**
   * The regression this whole block exists to prevent, stated as an oracle: a clinical entity with a
   * LIFECYCLE must replicate. Signing an imaging report is an `update`; if it parks, the report
   * never reaches the other workstations — and the reason is not retryable, so it never will.
   */
  it('a lifecycle clinical update MERGES — an imaging report must reach the other workstations', () => {
    const r = applyChange({
      existing: storedOf('ImagingOrder'),
      change: clinicalUpdate({ entityType: 'ImagingOrder' }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.note).toBe('réécrit')
  })

  it('closing a consultation merges as well (Encounter is not append-only)', () => {
    const r = applyChange({ existing: stored, change: clinicalUpdate() })
    expect(r.outcome).toBe('applied')
  })

  it('a demographic update is untouched by the clinical rule', () => {
    const r = applyChange({
      existing: stored,
      change: clinicalUpdate({ category: 'demographic' }),
    })
    expect(r.outcome).toBe('applied')
  })

  it('creating and deleting clinical rows stays allowed — only in-place rewriting is not', () => {
    const created = applyChange({
      existing: null,
      change: clinicalUpdate({
        op: 'create',
        patch: { updatedAtHlc: '000000000000030:00001:dev-b', version: 1 },
      }),
    })
    expect(created.outcome).toBe('applied')

    const deleted = applyChange({
      existing: stored,
      change: clinicalUpdate({
        op: 'delete',
        patch: { updatedAtHlc: '000000000000030:00001:dev-b', del: 1 },
      }),
    })
    expect(deleted.outcome).toBe('applied')
  })
})

/**
 * `fieldMeta` is the per-field clock the whole LWW merge rests on. It must only ever move FORWARD:
 * a merge that lets an older stamp overwrite a newer one makes every later comparison wrong, and
 * the damage compounds silently across syncs.
 */
describe('mergePayloadFieldAware — the per-field clock never runs backwards', () => {
  const T2 = '000000000000002:00001:dev-a'
  const T9 = '000000000000009:00001:dev-b'
  const T10 = '000000000000010:00001:dev-b'

  it('keeps the newest stamp per field, and keeps fields only one side knows about', () => {
    const merged = mergePayloadFieldAware(
      {
        id: 'p1',
        updatedAtHlc: T9,
        familyName: 'Diallo',
        phone: '111',
        fieldMeta: {
          familyName: { hlc: T9, deviceId: 'dev-b' },
          phone: { hlc: T2, deviceId: 'dev-a' },
        },
      } as never,
      {
        familyName: 'Traoré', // older stamp than stored → must LOSE
        phone: '222', // newer stamp than stored → must WIN
        givenName: 'Awa', // unknown to the base, stamped after it → must be ADDED
        fieldMeta: {
          familyName: { hlc: T2, deviceId: 'dev-a' },
          phone: { hlc: T9, deviceId: 'dev-b' },
          givenName: { hlc: T10, deviceId: 'dev-b' },
        },
      },
      T2,
    )

    expect(merged.familyName).toBe('Diallo')
    expect(merged.phone).toBe('222')
    expect(merged.givenName).toBe('Awa')

    // The clock itself: each field carries the NEWEST of the two stamps, never the incoming one
    // by default. `familyName` is the one that matters — the incoming stamp was older.
    expect(merged.fieldMeta).toEqual({
      familyName: { hlc: T9, deviceId: 'dev-b' },
      phone: { hlc: T9, deviceId: 'dev-b' },
      givenName: { hlc: T10, deviceId: 'dev-b' },
    })
  })

  /**
   * Found by writing the test above with a tie by accident: an unknown field stamped EXACTLY at
   * the base entity's clock was dropped. That is the correct behaviour and it deserves pinning,
   * because the alternative silently breaks convergence — comparison is strict `>`, so on a tie
   * every replica keeps what it already had and they all agree. A `>=` would let two servers that
   * received the same pair in a different order end up holding different data.
   */
  it('on an exact tie the stored value wins, so every replica converges the same way', () => {
    const merged = mergePayloadFieldAware(
      {
        id: 'p1',
        updatedAtHlc: T9,
        phone: 'stored',
        fieldMeta: { phone: { hlc: T9, deviceId: 'dev-b' } },
      } as never,
      { phone: 'incoming', fieldMeta: { phone: { hlc: T9, deviceId: 'dev-b' } } },
      T9,
    )
    expect(merged.phone).toBe('stored')
  })
})

/**
 * The rules that only show up in the seams — each one measured as a surviving mutant, i.e. a
 * place the code could change meaning without any test noticing.
 */
describe('applyChange — bookkeeping never regresses', () => {
  const OLD = '000000000000002:00001:dev-a'
  const NEW = '000000000000030:00001:dev-b'

  const freshPayload = {
    id: 'p1',
    kind: 'Patient',
    updatedAtHlc: NEW,
    version: 7,
    familyName: 'Diallo',
    phone: 'stored',
    fieldMeta: { familyName: { hlc: NEW, deviceId: 'dev-b' }, phone: { hlc: OLD, deviceId: 'dev-a' } },
  }
  const storedFresh = { payload: freshPayload as never, updatedAtHlc: NEW, version: 7 }

  it('a fresh FIELD on a stale ENTITY is stored, without dragging the entity clock backwards', () => {
    // dev-a edited `phone` after its last sync but its entity clock is behind dev-b's.
    const MID = '000000000000010:00001:dev-a'
    const r = applyChange({
      existing: storedFresh,
      change: baseChange({
        op: 'update',
        patch: {
          updatedAtHlc: MID, // entity-level: STALE against NEW
          version: 3, // and an older version…
          phone: 'fresher',
          fieldMeta: { phone: { hlc: MID, deviceId: 'dev-a' } },
        },
      }),
    })

    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.phone).toBe('fresher') // the field wins…
    expect(r.next?.updatedAtHlc).toBe(NEW) // …the entity clock does NOT move back
    expect(r.next?.version).toBe(7) // …nor does the version
    expect(r.next?.payload.familyName).toBe('Diallo') // …and nothing else was touched
  })

  it('when the whole entity IS newer, its bookkeeping is taken from the patch', () => {
    const stale = {
      payload: { ...freshPayload, updatedAtHlc: OLD } as never,
      updatedAtHlc: OLD,
      version: 1,
    }
    const r = applyChange({
      existing: stale,
      change: baseChange({
        op: 'update',
        patch: {
          updatedAtHlc: NEW,
          version: 9,
          deletedAt: null,
          phone: 'newer',
          fieldMeta: { phone: { hlc: NEW, deviceId: 'dev-b' } },
        },
      }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.updatedAtHlc).toBe(NEW)
    expect(r.next?.version).toBe(9)
  })

  it('an update where every single field loses is skipped, not written as a no-op', () => {
    // Writing here would bump the row for nothing and re-broadcast it to every workstation.
    const r = applyChange({
      existing: storedFresh,
      change: baseChange({
        op: 'update',
        patch: {
          updatedAtHlc: OLD,
          familyName: 'Traoré',
          fieldMeta: { familyName: { hlc: OLD, deviceId: 'dev-a' } },
        },
      }),
    })
    expect(r).toEqual({ outcome: 'skipped', reason: 'hlc_stale' })
  })
})

describe('applyChange — without any per-field clock, the entity clock decides', () => {
  const OLD = '000000000000002:00001:dev-a'
  const NEW = '000000000000030:00001:dev-b'
  // A stored row and patches that carry no `fieldMeta`: every field falls back to the entity HLC.
  const unstampedPayload = {
    id: 'p1',
    kind: 'Patient',
    updatedAtHlc: OLD,
    version: 1,
    familyName: 'Diallo',
  }
  const unstamped = { payload: unstampedPayload as never, updatedAtHlc: OLD, version: 1 }
  /** The same row, already carrying the newest entity clock. */
  const unstampedFresh = {
    payload: { ...unstampedPayload, updatedAtHlc: NEW } as never,
    updatedAtHlc: NEW,
    version: 1,
  }

  it('a newer update replaces the row wholesale', () => {
    const r = applyChange({
      existing: unstamped,
      change: baseChange({
        op: 'update',
        patch: { updatedAtHlc: NEW, version: 2, familyName: 'Traoré' },
      }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.familyName).toBe('Traoré')
    expect(r.next?.updatedAtHlc).toBe(NEW)
  })

  it('a stale update is refused — no field carries a clock that could rescue it', () => {
    const r = applyChange({
      existing: unstampedFresh,
      change: baseChange({ op: 'update', patch: { updatedAtHlc: OLD, familyName: 'Traoré' } }),
    })
    expect(r).toEqual({ outcome: 'skipped', reason: 'hlc_stale' })
  })

  it('the per-field path switches on as soon as ONE side carries a clock', () => {
    // Only the INCOMING patch has fieldMeta: its stamped field is judged on its own clock, not
    // flattened by the entity-level comparison.
    const r = applyChange({
      existing: unstampedFresh,
      change: baseChange({
        op: 'update',
        patch: {
          updatedAtHlc: OLD, // entity-stale…
          phone: '00 11 22 33',
          fieldMeta: { phone: { hlc: '000000000000040:00001:dev-c', deviceId: 'dev-c' } },
        },
      }),
    })
    // …yet the field is fresher than the row, so it survives instead of being dropped and acked.
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.phone).toBe('00 11 22 33')
    expect(r.next?.payload.familyName).toBe('Diallo')
  })
})

/**
 * Multi-device demographic convergence (field-level LWW): the contract two workstations editing one
 * record offline must satisfy. Append-only clinical entities are out of scope here.
 */
describe('multi-device demographic convergence', () => {
  it('two devices editing different fields converge to the union of freshest fields', () => {
    // Device A creates the patient.
    const created = applyChange({
      existing: null,
      change: baseChange({
        changeId: 'c-a1',
        deviceId: 'dev-a',
        hlc: '000000000000001:00001:dev-a',
        patch: {
          id: 'p1',
          kind: 'Patient',
          siteId: 'site-1',
          version: 1,
          updatedAtHlc: '000000000000001:00001:dev-a',
          deletedAt: null,
          familyName: 'Diallo',
          phone: '111',
          fieldMeta: {
            familyName: { hlc: '000000000000001:00001:dev-a', deviceId: 'dev-a' },
            phone: { hlc: '000000000000001:00001:dev-a', deviceId: 'dev-a' },
          },
        },
      }),
    })
    expect(created.outcome).toBe('applied')

    // Device B updates phone (offline).
    const afterB = applyChange({
      existing: created.next!,
      change: baseChange({
        changeId: 'c-b1',
        op: 'update',
        version: 2,
        baseVersion: 1,
        deviceId: 'dev-b',
        hlc: '000000000000002:00001:dev-b',
        changedFields: ['phone'],
        patch: {
          phone: '222',
          version: 2,
          updatedAtHlc: '000000000000002:00001:dev-b',
          fieldMeta: {
            phone: { hlc: '000000000000002:00001:dev-b', deviceId: 'dev-b' },
          },
        },
      }),
    })
    expect(afterB.outcome).toBe('applied')

    // Device A updates familyName with a newer HLC; phone from B must survive.
    const afterA = applyChange({
      existing: afterB.next!,
      change: baseChange({
        changeId: 'c-a2',
        op: 'update',
        version: 3,
        baseVersion: 1,
        deviceId: 'dev-a',
        hlc: '000000000000003:00001:dev-a',
        changedFields: ['familyName'],
        patch: {
          familyName: 'Koné',
          version: 3,
          updatedAtHlc: '000000000000003:00001:dev-a',
          fieldMeta: {
            familyName: { hlc: '000000000000003:00001:dev-a', deviceId: 'dev-a' },
          },
        },
      }),
    })
    expect(afterA.outcome).toBe('applied')
    expect(afterA.next?.payload.familyName).toBe('Koné')
    expect(afterA.next?.payload.phone).toBe('222')
  })

  it('same field, two devices: newer HLC wins (LWW)', () => {
    const base = applyChange({
      existing: null,
      change: baseChange({
        patch: {
          id: 'p1',
          kind: 'Patient',
          siteId: 'site-1',
          version: 1,
          updatedAtHlc: '000000000000001:00001:dev-a',
          deletedAt: null,
          phone: '111',
          fieldMeta: {
            phone: { hlc: '000000000000001:00001:dev-a', deviceId: 'dev-a' },
          },
        },
      }),
    })
    const late = applyChange({
      existing: base.next!,
      change: baseChange({
        op: 'update',
        version: 2,
        baseVersion: 1,
        deviceId: 'dev-b',
        hlc: '000000000000002:00001:dev-b',
        changedFields: ['phone'],
        patch: {
          phone: '999',
          version: 2,
          updatedAtHlc: '000000000000002:00001:dev-b',
          fieldMeta: {
            phone: { hlc: '000000000000002:00001:dev-b', deviceId: 'dev-b' },
          },
        },
      }),
    })
    const stale = applyChange({
      existing: late.next!,
      change: baseChange({
        op: 'update',
        version: 2,
        baseVersion: 1,
        deviceId: 'dev-a',
        hlc: '000000000000001:00050:dev-a',
        changedFields: ['phone'],
        patch: {
          phone: '000',
          version: 2,
          updatedAtHlc: '000000000000001:00050:dev-a',
          fieldMeta: {
            phone: { hlc: '000000000000001:00050:dev-a', deviceId: 'dev-a' },
          },
        },
      }),
    })
    // Stale HLC must not overwrite the fresher phone.
    expect(stale.outcome === 'applied' || stale.outcome === 'skipped').toBe(true)
    // Whichever path the merge takes, the fresher phone must win — assert unconditionally.
    const finalPhone = stale.outcome === 'applied' ? stale.next?.payload.phone : late.next?.payload.phone
    expect(finalPhone).toBe('999')
  })
})

/**
 * — sealed full-field LWW.
 *
 * When either side carries `enc`, merge EVERY domain field per field HLC; `enc` stays
 * whole-record LWW on the entity HLC; `fieldMeta.enc` from a patch is never adopted.
 *
 * Sabotage oracle (what this suite would break if whole-record sealed LWW returned):
 * drop the field loop in `mergeSealedPayload` and adopt the patch wholesale when
 * `entityNewer` — then test A fails (device B's `reportSignature` is wiped by device A's later
 * `status` patch) and test D fails (field-only win no longer bumps `updatedAtHlc` above the
 * stored watermark, so peers' pull cursors skip the row).
 */
describe('sealed full-field LWW', () => {
  const T1 = '000000000000001:00001:dev-a'
  const T2 = '000000000000002:00001:dev-b'
  const T3 = '000000000000003:00001:dev-a'
  const T5 = '000000000000005:00001:dev-a'
  const T6 = '000000000000006:00001:dev-b'
  const T99 = '000000000000099:00001:dev-x'

  const encA = { v: 1, iv: 'iv-a', ct: 'ct-a', tag: 'tag-a' }
  const encB = { v: 1, iv: 'iv-b', ct: 'ct-b', tag: 'tag-b' }

  const imagingBase = (over: Partial<WireChange> = {}): WireChange =>
    baseChange({
      entityType: 'ImagingOrder',
      entityId: 'img-1',
      category: 'clinical',
      ...over,
    })

  /** Sealed ImagingOrder already on the server (status + reportSignature are clearKeys). */
  const sealedImaging = (over: Record<string, unknown> = {}) => ({
    payload: {
      id: 'img-1',
      kind: 'ImagingOrder',
      siteId: 'site-1',
      version: 1,
      updatedAtHlc: T1,
      deletedAt: null,
      patientId: 'p1',
      status: 'requested',
      reportSignature: null,
      enc: encA,
      fieldMeta: {
        status: { hlc: T1, deviceId: 'dev-a' },
        reportSignature: { hlc: T1, deviceId: 'dev-a' },
      },
      ...over,
    } as never,
    updatedAtHlc: (over.updatedAtHlc as string | undefined) ?? T1,
    version: (over.version as number | undefined) ?? 1,
  })

  it('A — two devices updating different clearKeys: both survive sequential applyChange', () => {
    // Device B stamps reportSignature (offline) while status stays requested.
    const afterB = applyChange({
      existing: sealedImaging(),
      change: imagingBase({
        changeId: 'c-b1',
        op: 'update',
        version: 2,
        baseVersion: 1,
        deviceId: 'dev-b',
        hlc: T2,
        changedFields: ['reportSignature'],
        patch: {
          reportSignature: 'user-signatory',
          version: 2,
          updatedAtHlc: T2,
          enc: encA,
          fieldMeta: {
            reportSignature: { hlc: T2, deviceId: 'dev-b' },
          },
        },
      }),
    })
    expect(afterB.outcome).toBe('applied')
    expect(afterB.next?.payload.reportSignature).toBe('user-signatory')
    expect(afterB.next?.payload.status).toBe('requested')

    // Device A later advances status; B's reportSignature must still be there (clearKey union).
    const afterA = applyChange({
      existing: afterB.next!,
      change: imagingBase({
        changeId: 'c-a2',
        op: 'update',
        version: 3,
        baseVersion: 1,
        deviceId: 'dev-a',
        hlc: T3,
        changedFields: ['status'],
        patch: {
          status: 'reported',
          version: 3,
          updatedAtHlc: T3,
          enc: encA,
          fieldMeta: {
            status: { hlc: T3, deviceId: 'dev-a' },
          },
        },
      }),
    })
    expect(afterA.outcome).toBe('applied')
    expect(afterA.next?.payload.status).toBe('reported')
    expect(afterA.next?.payload.reportSignature).toBe('user-signatory')
  })

  it('B — enc remains whole-record LWW: newer entity HLC replaces the entire envelope', () => {
    const r = applyChange({
      existing: sealedImaging({ updatedAtHlc: T1 }),
      change: imagingBase({
        op: 'update',
        version: 2,
        baseVersion: 1,
        hlc: T5,
        changedFields: ['enc'],
        patch: {
          enc: encB,
          version: 2,
          updatedAtHlc: T5,
        },
      }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.enc).toEqual(encB)
    expect(r.next?.updatedAtHlc).toBe(T5)
    // ClearKeys untouched by an enc-only patch.
    expect(r.next?.payload.status).toBe('requested')
  })

  it('C — domain fields merge per field HLC; fieldMeta.enc cannot force a stale enc', () => {
    const existing = sealedImaging({
      updatedAtHlc: T5,
      status: 'reported',
      fieldMeta: {
        status: { hlc: T5, deviceId: 'dev-a' },
        reportSignature: { hlc: T1, deviceId: 'dev-a' },
      },
    })
    // Entity HLC is STALE (T2 < T5) but fieldMeta.enc claims T99 — must NOT adopt encB.
    // family / phone are ordinary domain fields: they merge per field HLC.
    const r = applyChange({
      existing,
      change: imagingBase({
        op: 'update',
        version: 2,
        baseVersion: 1,
        hlc: T2,
        changedFields: ['enc', 'family', 'phone'],
        patch: {
          enc: encB,
          family: 'Diallo',
          phone: '00 76 00 00',
          status: 'reported', // field HLC fresher than stored → may win
          version: 2,
          updatedAtHlc: T2,
          fieldMeta: {
            enc: { hlc: T99, deviceId: 'dev-x' },
            status: { hlc: T6, deviceId: 'dev-b' },
            family: { hlc: T99, deviceId: 'dev-x' },
          },
        },
      }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.enc).toEqual(encA) // stale entity HLC → keep stored enc
    expect(r.next?.payload.status).toBe('reported') // field LWW still applies
    expect(r.next?.payload.family).toBe('Diallo') // field HLC T99 > watermark T5 → adopted
    // The stored row never had a phone (no value, no clock): the late value is its first. A field
    // the row does carry still needs a fresher clock (`a field the stored record never had`).
    expect(r.next?.payload.phone).toBe('00 76 00 00')
    expect(r.next?.payload.fieldMeta).not.toHaveProperty('enc')
    expect(r.next?.payload.fieldMeta).toHaveProperty('family')
  })

  it('D — clearKey-only win advances next.updatedAtHlc above the previous entity watermark', () => {
    // Stored row sits at entity watermark T5; a fresher clearKey (T6) arrives on a STALE entity
    // clock (T2). Without the watermark bump, peers whose pull cursor already sits at T5 would
    // never re-fetch the row and would miss the status change.
    const existing = sealedImaging({
      updatedAtHlc: T5,
      version: 3,
      fieldMeta: {
        status: { hlc: T1, deviceId: 'dev-a' },
        reportSignature: { hlc: T1, deviceId: 'dev-a' },
      },
    })
    const r = applyChange({
      existing: { ...existing, updatedAtHlc: T5, version: 3 },
      change: imagingBase({
        op: 'update',
        version: 2,
        baseVersion: 1,
        hlc: T2,
        changedFields: ['status'],
        patch: {
          status: 'completed',
          version: 2,
          updatedAtHlc: T2, // stale entity HLC
          enc: encA,
          fieldMeta: {
            status: { hlc: T6, deviceId: 'dev-b' }, // fresher than watermark T5
          },
        },
      }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.status).toBe('completed')
    expect(r.next?.updatedAtHlc).toBe(T6)
    expect(hlcNewer(r.next!.updatedAtHlc, T5)).toBe(true)
    // Entity bookkeeping must not regress toward the stale patch.
    expect(r.next?.version).toBe(3)
  })

  it('E — a fieldMeta stamp WITHOUT its value is never adopted (valueless-stamp poisoning)', () => {
    // Attack shape: a patch carries one legitimate win (status) but OMITS `reportSignature` while
    // stamping fieldMeta.reportSignature near the +48h skew ceiling (T99 stands in for it). If that
    // stamp were adopted, every honest reportSignature edit would lose hlcNewer() against it until
    // the wall clock caught up — a renewable, silent server-side suppression of corrections.
    const poisoned = applyChange({
      existing: sealedImaging(),
      change: imagingBase({
        op: 'update',
        version: 2,
        baseVersion: 1,
        hlc: T2,
        changedFields: ['status'],
        patch: {
          status: 'in-progress',
          version: 2,
          updatedAtHlc: T2,
          enc: encB,
          fieldMeta: {
            status: { hlc: T2, deviceId: 'dev-b' },
            reportSignature: { hlc: T99, deviceId: 'dev-x' }, // stamp with no value beside it
          },
        },
      }),
    })
    expect(poisoned.outcome).toBe('applied')
    expect(poisoned.next?.payload.status).toBe('in-progress')
    // The poisoned stamp did NOT land: reportSignature keeps its stored T1 stamp.
    expect(poisoned.next?.payload.fieldMeta).toMatchObject({
      reportSignature: { hlc: T1, deviceId: 'dev-a' },
    })
    // And the honest edit that follows still wins.
    const honest = applyChange({
      existing: {
        payload: poisoned.next!.payload,
        updatedAtHlc: poisoned.next!.updatedAtHlc,
        version: poisoned.next!.version,
      },
      change: imagingBase({
        op: 'update',
        version: 3,
        baseVersion: 2,
        hlc: T3,
        changedFields: ['reportSignature'],
        patch: {
          reportSignature: 'dr-x',
          version: 3,
          updatedAtHlc: T3,
          enc: encB,
          fieldMeta: { reportSignature: { hlc: T3, deviceId: 'dev-a' } },
        },
      }),
    })
    expect(honest.outcome).toBe('applied')
    expect(honest.next?.payload.reportSignature).toBe('dr-x')
  })

  it('unsealed rows keep mergePayloadFieldAware behaviour (enc absent on both sides)', () => {
    const existing = {
      payload: {
        id: 'p1',
        kind: 'Patient',
        siteId: 'site-1',
        version: 1,
        updatedAtHlc: T1,
        deletedAt: null,
        familyName: 'Diallo',
        phone: '111',
        fieldMeta: {
          familyName: { hlc: T1, deviceId: 'dev-a' },
          phone: { hlc: T1, deviceId: 'dev-a' },
        },
      } as never,
      updatedAtHlc: T1,
      version: 1,
    }
    const r = applyChange({
      existing,
      change: baseChange({
        op: 'update',
        version: 2,
        baseVersion: 1,
        hlc: T2,
        changedFields: ['phone'],
        patch: {
          phone: '222',
          version: 2,
          updatedAtHlc: T2,
          fieldMeta: { phone: { hlc: T2, deviceId: 'dev-b' } },
        },
      }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.phone).toBe('222')
    expect(r.next?.payload.familyName).toBe('Diallo')
  })

  it('mergeSealedPayload returns null when nothing wins', () => {
    const existing = {
      id: 'img-1',
      kind: 'ImagingOrder' as const,
      siteId: 'site-1',
      version: 3,
      updatedAtHlc: T5,
      deletedAt: null,
      status: 'reported',
      enc: encA,
      fieldMeta: { status: { hlc: T5, deviceId: 'dev-a' } },
    }
    const result = mergeSealedPayload(
      existing,
      {
        status: 'requested',
        updatedAtHlc: T2,
        enc: encB,
        fieldMeta: {
          status: { hlc: T2, deviceId: 'dev-b' },
          enc: { hlc: T99, deviceId: 'dev-x' },
        },
      },
      T2,
    )
    expect(result).toBeNull()
  })
})

describe('applyChange — billing / pharmacy journals', () => {
  const invoiceStored = {
    payload: {
      id: 'inv-1',
      kind: 'Invoice' as const,
      siteId: 'site-1',
      version: 1,
      deletedAt: null,
      updatedAtHlc: '000000000000002:00001:dev-a',
      status: 'issued',
      lines: [{ label: 'Consult', unitPriceXof: 2000, quantity: 1 }],
      readableId: 'F-26-0001',
      notes: 'original',
    },
    updatedAtHlc: '000000000000002:00001:dev-a',
    version: 1,
  }

  it('a newer notes update cannot rewrite frozen invoice lines', () => {
    const r = applyChange({
      existing: invoiceStored,
      change: baseChange({
        op: 'update',
        entityType: 'Invoice',
        category: 'financial',
        hlc: '000000000000030:00001:dev-b',
        patch: {
          updatedAtHlc: '000000000000030:00001:dev-b',
          notes: 'corrected',
          lines: [{ label: 'FORGED', unitPriceXof: 1, quantity: 99 }],
          readableId: 'F-FORGED',
        },
      }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.notes).toBe('corrected')
    expect(r.next?.payload.lines).toEqual([{ label: 'Consult', unitPriceXof: 2000, quantity: 1 }])
    expect(r.next?.payload.readableId).toBe('F-26-0001')
  })

  it('void absorbs: a later issued-status patch cannot resurrect a voided invoice', () => {
    const voided = {
      ...invoiceStored,
      payload: {
        ...invoiceStored.payload,
        status: 'void',
        voidedAt: '2026-08-13T10:00:00Z',
        voidReason: 'duplicate',
        updatedAtHlc: '000000000000010:00001:dev-a',
      },
      updatedAtHlc: '000000000000010:00001:dev-a',
    }
    const r = applyChange({
      existing: voided,
      change: baseChange({
        op: 'update',
        entityType: 'Invoice',
        category: 'financial',
        hlc: '000000000000040:00001:dev-b',
        patch: {
          updatedAtHlc: '000000000000040:00001:dev-b',
          status: 'issued',
          notes: 'still collecting',
        },
      }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.status).toBe('void')
    expect(r.next?.payload.voidedAt).toBe('2026-08-13T10:00:00Z')
    expect(r.next?.payload.notes).toBe('still collecting')
  })

  it('quantityOnHand never wins a StockItem LWW race', () => {
    const existing = {
      payload: {
        id: 'stk-1',
        kind: 'StockItem',
        updatedAtHlc: '000000000000002:00001:dev-a',
        label: 'Paracétamol',
        quantityOnHand: 10,
        fieldMeta: {
          label: { hlc: '000000000000002:00001:dev-a', deviceId: 'dev-a' },
          quantityOnHand: { hlc: '000000000000002:00001:dev-a', deviceId: 'dev-a' },
        },
      } as never,
      updatedAtHlc: '000000000000002:00001:dev-a',
      version: 1,
    }
    const r = applyChange({
      existing,
      change: baseChange({
        op: 'update',
        entityType: 'StockItem',
        category: 'inventory',
        hlc: '000000000000030:00001:dev-b',
        patch: {
          updatedAtHlc: '000000000000030:00001:dev-b',
          label: 'Paracétamol 500',
          quantityOnHand: 9,
          fieldMeta: {
            label: { hlc: '000000000000030:00001:dev-b', deviceId: 'dev-b' },
            quantityOnHand: { hlc: '000000000000030:00001:dev-b', deviceId: 'dev-b' },
          },
        },
      }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.label).toBe('Paracétamol 500')
    expect(r.next?.payload.quantityOnHand).toBe(10)
  })
})

describe('applyChange — nested ledger absorb', () => {
  const T2 = '000000000000002:00001:dev-a'
  const T30 = '000000000000030:00001:dev-b'

  it('concurrent Prescription dispenses take max dispensedQuantity per line', () => {
    const lines = [
      { label: 'Amoxicilline', dosage: '1g x3', quantity: 21, dispensedQuantity: 7 },
      { label: 'Paracétamol', dosage: '1g x3', quantity: 20, dispensedQuantity: 0 },
    ]
    const existing = {
      payload: {
        id: 'rx-1',
        kind: 'Prescription' as const,
        updatedAtHlc: T2,
        status: 'active',
        lines,
        fieldMeta: { lines: { hlc: T2, deviceId: 'dev-a' } },
      } as never,
      updatedAtHlc: T2,
      version: 1,
    }
    const r = applyChange({
      existing,
      change: baseChange({
        op: 'update',
        entityType: 'Prescription',
        category: 'clinical',
        hlc: T30,
        patch: {
          updatedAtHlc: T30,
          status: 'active',
          // Peer dispensed line 1 only; would wipe line-0 progress under plain LWW.
          lines: [
            { label: 'Amoxicilline', dosage: '1g x3', quantity: 21, dispensedQuantity: 0 },
            { label: 'Paracétamol', dosage: '1g x3', quantity: 20, dispensedQuantity: 10 },
          ],
          fieldMeta: {
            lines: { hlc: T30, deviceId: 'dev-b' },
            status: { hlc: T30, deviceId: 'dev-b' },
          },
        },
      }),
    })
    expect(r.outcome).toBe('applied')
    const nextLines = r.next?.payload.lines as Array<{ dispensedQuantity?: number; label: string }>
    expect(nextLines[0].dispensedQuantity).toBe(7)
    expect(nextLines[1].dispensedQuantity).toBe(10)
    expect(nextLines[0].label).toBe('Amoxicilline')
    // Neither line is finished yet — status stays active.
    expect(r.next?.payload.status).toBe('active')
  })

  it('concurrent Prescription line finishes derive status completed (LWW would leave active)', () => {
    // Two pharmacists each finish a different line offline. Both replicas stay `active` because
    // the other line is still pending on their copy; after line absorb every line is full, but
    // status LWW of active vs active would never flip to completed.
    const existing = {
      payload: {
        id: 'rx-status-1',
        kind: 'Prescription' as const,
        updatedAtHlc: T2,
        status: 'active',
        lines: [
          { label: 'Amoxicilline', dosage: '1g x3', quantity: 21, dispensedQuantity: 21 },
          { label: 'Paracétamol', dosage: '1g x3', quantity: 20, dispensedQuantity: 0 },
        ],
        fieldMeta: {
          lines: { hlc: T2, deviceId: 'dev-a' },
          status: { hlc: T2, deviceId: 'dev-a' },
        },
      } as never,
      updatedAtHlc: T2,
      version: 1,
    }
    const r = applyChange({
      existing,
      change: baseChange({
        op: 'update',
        entityType: 'Prescription',
        category: 'clinical',
        hlc: T30,
        patch: {
          updatedAtHlc: T30,
          status: 'active',
          lines: [
            { label: 'Amoxicilline', dosage: '1g x3', quantity: 21, dispensedQuantity: 0 },
            { label: 'Paracétamol', dosage: '1g x3', quantity: 20, dispensedQuantity: 20 },
          ],
          fieldMeta: {
            lines: { hlc: T30, deviceId: 'dev-b' },
            status: { hlc: T30, deviceId: 'dev-b' },
          },
        },
      }),
    })
    expect(r.outcome).toBe('applied')
    const nextLines = r.next?.payload.lines as Array<{ dispensedQuantity?: number }>
    expect(nextLines[0].dispensedQuantity).toBe(21)
    expect(nextLines[1].dispensedQuantity).toBe(20)
    expect(r.next?.payload.status).toBe('completed')
  })

  it('a cancelled Prescription stays cancelled when a concurrent dispense arrives later', () => {
    const existing = {
      payload: {
        id: 'rx-cancel-1',
        kind: 'Prescription' as const,
        updatedAtHlc: T2,
        status: 'cancelled',
        cancelledAt: '2026-01-01T00:00:00.000Z',
        cancelReason: 'prescriber stop',
        lines: [{ label: 'Amoxicilline', dosage: '1g x3', quantity: 21, dispensedQuantity: 0 }],
        fieldMeta: {
          lines: { hlc: T2, deviceId: 'dev-a' },
          status: { hlc: T2, deviceId: 'dev-a' },
        },
      } as never,
      updatedAtHlc: T2,
      version: 1,
    }
    const r = applyChange({
      existing,
      change: baseChange({
        op: 'update',
        entityType: 'Prescription',
        category: 'clinical',
        hlc: T30,
        patch: {
          updatedAtHlc: T30,
          status: 'completed',
          lines: [{ label: 'Amoxicilline', dosage: '1g x3', quantity: 21, dispensedQuantity: 21 }],
          fieldMeta: {
            lines: { hlc: T30, deviceId: 'dev-b' },
            status: { hlc: T30, deviceId: 'dev-b' },
          },
        },
      }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.status).toBe('cancelled')
    expect(r.next?.payload.cancelledAt).toBe('2026-01-01T00:00:00.000Z')
    expect(r.next?.payload.cancelReason).toBe('prescriber stop')
    const nextLines = r.next?.payload.lines as Array<{ dispensedQuantity?: number }>
    expect(nextLines[0].dispensedQuantity).toBe(21)
  })

  it('a forged Prescription lines rewrite cannot alter sealed posology or shrink the array', () => {
    const lines = [
      { label: 'Amoxicilline', dosage: '1g x3', quantity: 21, dispensedQuantity: 5 },
      { label: 'Paracétamol', dosage: '1g x3', quantity: 20 },
    ]
    const existing = {
      payload: {
        id: 'rx-2',
        kind: 'Prescription' as const,
        updatedAtHlc: T2,
        lines,
        fieldMeta: { lines: { hlc: T2, deviceId: 'dev-a' } },
      } as never,
      updatedAtHlc: T2,
      version: 1,
    }
    const r = applyChange({
      existing,
      change: baseChange({
        op: 'update',
        entityType: 'Prescription',
        category: 'clinical',
        hlc: T30,
        patch: {
          updatedAtHlc: T30,
          lines: [{ label: 'FORGED', dosage: 'overdose', quantity: 999, dispensedQuantity: 1 }],
          fieldMeta: { lines: { hlc: T30, deviceId: 'dev-b' } },
        },
      }),
    })
    expect(r.outcome).toBe('applied')
    expect(r.next?.payload.lines).toEqual([
      { label: 'Amoxicilline', dosage: '1g x3', quantity: 21, dispensedQuantity: 5 },
      { label: 'Paracétamol', dosage: '1g x3', quantity: 20 },
    ])
  })
})

/**
 * The EDGE cases of the nested-ledger absorb. The block above proves the happy paths —
 * max dispense, no shrink — and the branches below cover the cases a hostile or buggy peer
 * actually produces: a field that is not an array, a row that is not an object, an array that is
 * longer or shorter than the stored one.
 * This is the code path that decides whether a piece of clinical history survives a merge, so
 * "probably fine" is not a standard it can be held to.
 */
describe('applyChange — nested ledger absorb, the edges', () => {
  const T2 = '000000000000002:00001:dev-a'
  const T30 = '000000000000030:00001:dev-b'

  /** A stored lifecycle entity of `kind`, with `fields` merged into its payload. */
  const storedEntity = (kind: string, fields: Record<string, unknown>) => ({
    payload: { id: 'e-1', kind, updatedAtHlc: T2, ...fields } as never,
    updatedAtHlc: T2,
    version: 1,
  })

  /**
   * Runs the change and REQUIRES it to have applied, returning the merged payload.
   *
   * Not a convenience: every assertion below reads `next.payload`, and on a `skipped` outcome
   * `next` is undefined — so `expect(r.next?.payload.lines).toEqual([])` and
   * `expect('lines' in (r.next?.payload ?? {})).toBe(false)` would BOTH pass on a change that never
   * merged anything. That is a suite measuring nothing while reporting green,
   * and it is the specific way an edge-case suite over an optional-chained result rots.
   */
  const appliedPayload = (input: Parameters<typeof applyChange>[0]) => {
    const r = applyChange(input)
    expect(r.outcome, `expected applied, got ${r.outcome} (${r.reason ?? '-'})`).toBe('applied')
    if (r.outcome !== 'applied') throw new Error('unreachable')
    return r.next.payload
  }

  /** An update from another device that wins field LWW on `fields`. */
  const incoming = (entityType: string, fields: Record<string, unknown>) =>
    baseChange({
      op: 'update',
      entityType: entityType as WireChange['entityType'],
      entityId: 'e-1',
      category: 'clinical',
      hlc: T30,
      patch: {
        updatedAtHlc: T30,
        ...fields,
        fieldMeta: Object.fromEntries(
          Object.keys(fields).map((k) => [k, { hlc: T30, deviceId: 'dev-b' }]),
        ),
      },
    })

  it('treats a ledger field that is not an array as empty rather than trusting it', () => {
    // A peer sending `lines: "oops"` must not reach the absorb code as a string.
    const payload = appliedPayload({
      existing: storedEntity('Prescription', { lines: 'oops' }),
      change: incoming('Prescription', { lines: 42 }),
    })
    expect(payload.lines).toEqual([])
  })

  it('drops ledger rows that are not objects, keeping the ones that are', () => {
    const line = { label: 'Amoxicilline', dosage: '1g x3', quantity: 21 }
    const payload = appliedPayload({
      existing: storedEntity('Prescription', { lines: [line, null, 'x'] }),
      change: incoming('Prescription', { lines: [7, line] }),
    })
    expect(payload.lines).toEqual([line])
  })

  it('refuses a forged prescription line append once storage already holds lines', () => {
    // Incoming array LONGER than stored: growth used to append under LWW and let a
    // prescription:write peer smuggle an extra drug. Length is frozen to storage.
    const l1 = { label: 'Amoxicilline', dosage: '1g x3', quantity: 21 }
    const l2 = { label: 'Paracétamol', dosage: '1g x3', quantity: 20 }
    const payload = appliedPayload({
      existing: storedEntity('Prescription', { lines: [l1] }),
      change: incoming('Prescription', { lines: [l1, l2] }),
    })
    expect(payload.lines).toEqual([l1])
  })

  it('takes incoming lines when storage has none yet (first materialisation)', () => {
    const l1 = { label: 'Amoxicilline', dosage: '1g x3', quantity: 21 }
    const l2 = { label: 'Paracétamol', dosage: '1g x3', quantity: 20 }
    const payload = appliedPayload({
      existing: storedEntity('Prescription', { lines: [] }),
      change: incoming('Prescription', { lines: [l1, l2] }),
    })
    expect(payload.lines).toEqual([l1, l2])
  })

  it('never shrinks the prescription to a truncated incoming array', () => {
    // Stored LONGER than incoming: a forged truncation must not remove a prescribed line.
    const l1 = { label: 'Amoxicilline', dosage: '1g x3', quantity: 21 }
    const l2 = { label: 'Paracétamol', dosage: '1g x3', quantity: 20 }
    const payload = appliedPayload({
      existing: storedEntity('Prescription', { lines: [l1, l2] }),
      change: incoming('Prescription', { lines: [l1] }),
    })
    expect(payload.lines).toEqual([l1, l2])
  })

  it('keeps the stored dispense when the incoming line carries none, and leaves an undispensed line undispensed', () => {
    const dispensed = { label: 'Amoxicilline', quantity: 21, dispensedQuantity: 5 }
    const bare = { label: 'Amoxicilline', quantity: 21 }
    const payload = appliedPayload({
      existing: storedEntity('Prescription', { lines: [dispensed, bare] }),
      change: incoming('Prescription', { lines: [bare, bare] }),
    })
    // Line 0: stored 5 vs incoming none → 5 survives (dispense is monotonic).
    // Line 1: neither side ever dispensed → the field stays ABSENT, never a fabricated 0.
    expect(payload.lines).toEqual([dispensed, bare])
    expect('dispensedQuantity' in ((payload.lines as Record<string, unknown>[])[1] ?? {})).toBe(false)
  })

  it('ignores a non-numeric dispensedQuantity instead of letting it win the max', () => {
    const stored = { label: 'Amoxicilline', quantity: 21, dispensedQuantity: 5 }
    const payload = appliedPayload({
      existing: storedEntity('Prescription', { lines: [stored] }),
      change: incoming('Prescription', { lines: [{ ...stored, dispensedQuantity: 'lots' }] }),
    })
    expect(payload.lines).toEqual([stored])
  })

  it('keeps a Prescription with no lines field absent, and an empty one empty', () => {
    expect(
      'lines' in
        appliedPayload({
          existing: storedEntity('Prescription', { status: 'issued' }),
          change: incoming('Prescription', { status: 'dispensed' }),
        }),
    ).toBe(false)
    expect(
      appliedPayload({
        existing: storedEntity('Prescription', { lines: [] }),
        change: incoming('Prescription', { lines: [] }),
      }).lines,
    ).toEqual([])
  })
})

/**
 * Twins registered on two workstations. Each writes the delivery's whole `births` array with its own
 * baby's link only, so plain LWW kept one link: the other baby's chart could no longer be reached
 * from the delivery, which offered to register that baby again.
 */
describe('applyChange — a newborn registered on another workstation', () => {
  const T20 = '000000000000020:00001:dev-a'
  const T30 = '000000000000030:00001:dev-b'
  const born = (order: number, newbornPatientId?: string) => ({
    order,
    outcome: 'live-birth',
    sex: 'female',
    ...(newbornPatientId ? { newbornPatientId } : {}),
  })
  const delivery = (hlc: string, births: unknown[], sealed = false): Record<string, unknown> => ({
    id: 'del-1',
    kind: 'Delivery',
    status: 'completed',
    updatedAtHlc: hlc,
    births,
    ...(sealed ? { enc: `envelope@${hlc}` } : {}),
    fieldMeta: { births: { hlc, deviceId: hlc.slice(-5) } },
  })
  const stored = (payload: Record<string, unknown>) => ({
    payload: payload as never,
    updatedAtHlc: String(payload.updatedAtHlc),
    version: 2,
  })
  const registration = (hlc: string, births: unknown[], sealed = false) =>
    baseChange({
      op: 'update',
      entityType: 'Delivery',
      entityId: 'del-1',
      category: 'clinical',
      hlc,
      deviceId: hlc.slice(-5),
      changedFields: ['births'],
      patch: {
        updatedAtHlc: hlc,
        births,
        ...(sealed ? { enc: `envelope@${hlc}` } : {}),
        fieldMeta: { births: { hlc, deviceId: hlc.slice(-5) } },
      },
    })

  for (const sealed of [false, true]) {
    const label = sealed ? ' (sealed)' : ''

    it(`keeps the first baby's link when the second baby's registration arrives later${label}`, () => {
      const r = applyChange({
        existing: stored(delivery(T20, [born(1, 'baby-1'), born(2)], sealed)),
        change: registration(T30, [born(1), born(2, 'baby-2')], sealed),
      })
      expect(r.outcome).toBe('applied')
      expect(r.next?.payload.births).toEqual([born(1, 'baby-1'), born(2, 'baby-2')])
      expect(r.next?.updatedAtHlc).toBe(T30)
    })

    it(`takes a link from a registration written earlier but sent last${label}`, () => {
      const payload = delivery(T30, [born(1), born(2, 'baby-2')], sealed)
      const existing = stored(payload)
      const r = applyChange({
        existing,
        change: registration(T20, [born(1, 'baby-1'), born(2)], sealed),
      })
      expect(r.outcome).toBe('applied')
      expect(r.next?.payload.births).toEqual([born(1, 'baby-1'), born(2, 'baby-2')])
      // Only the link: the rest of the stored record, its envelope and its clock stay. The server
      // stamps the row above that clock (`advanceWatermarkIfStalled`), so every workstation fetches it.
      expect(r.next?.payload).toEqual({
        ...payload,
        births: [born(1, 'baby-1'), born(2, 'baby-2')],
      })
      expect(r.next?.updatedAtHlc).toBe(T30)
      expect(r.next?.version).toBe(2)
    })
  }

  it('still skips an earlier change that brings no link the stored delivery lacks', () => {
    const r = applyChange({
      existing: stored(delivery(T30, [born(1, 'baby-1'), born(2, 'baby-2')])),
      change: registration(T20, [born(1, 'baby-1'), born(2)]),
    })
    expect(r).toEqual({ outcome: 'skipped', reason: 'hlc_stale' })
  })

  it('keeps the link the winning array holds, and brings back no birth it left out', () => {
    const r = applyChange({
      existing: stored(delivery(T20, [born(1, 'baby-1'), born(2, 'baby-x')])),
      change: registration(T30, [born(1, 'baby-other')]),
    })
    expect(r.next?.payload.births).toEqual([born(1, 'baby-other')])
  })

  it('leaves the births of any other kind as they merged', () => {
    const r = applyChange({
      existing: stored({ ...delivery(T20, [born(1, 'baby-1')]), kind: 'Pregnancy' }),
      change: { ...registration(T30, [born(1)]), entityType: 'Pregnancy' },
    })
    expect(r.next?.payload.births).toEqual([born(1)])
  })
})
