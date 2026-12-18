import { describe, expect, it } from 'vitest'
import {
  adoptServerIdentity,
  compareServerIdentity,
  isDivergence,
  rememberServerIdentity,
  type RememberedServerIdentity,
} from './serverIdentity.js'

const EPOCH_A = '11111111-1111-4111-8111-111111111111'
const EPOCH_B = '22222222-2222-4222-8222-222222222222'
const remembered = (over: Partial<RememberedServerIdentity> = {}): RememberedServerIdentity => ({
  siteEpoch: EPOCH_A,
  maxAcceptedChanges: 100,
  ...over,
})

describe('compareServerIdentity', () => {
  it('adopts on first contact', () => {
    expect(compareServerIdentity(null, { siteEpoch: EPOCH_A, acceptedChanges: 0 })).toBe('first-contact')
  })

  it('accepts the same instance moving forward', () => {
    expect(compareServerIdentity(remembered(), { siteEpoch: EPOCH_A, acceptedChanges: 140 })).toBe('ok')
  })

  it('accepts the same instance standing still', () => {
    expect(compareServerIdentity(remembered(), { siteEpoch: EPOCH_A, acceptedChanges: 100 })).toBe('ok')
  })

  it('reports a rollback when the count regresses under an unchanged epoch', () => {
    expect(compareServerIdentity(remembered(), { siteEpoch: EPOCH_A, acceptedChanges: 40 })).toBe(
      'rollback',
    )
  })

  it('reports a replacement when the epoch changes, even if the count is higher', () => {
    expect(compareServerIdentity(remembered(), { siteEpoch: EPOCH_B, acceptedChanges: 999 })).toBe(
      'replaced',
    )
  })

  it.each([
    ['nothing at all', null],
    ['no epoch', { acceptedChanges: 1 }],
    ['an empty epoch', { siteEpoch: '', acceptedChanges: 1 }],
    ['no count', { siteEpoch: EPOCH_A }],
    ['a non-finite count', { siteEpoch: EPOCH_A, acceptedChanges: Number.NaN }],
  ])('cannot verify a server reporting %s', (_label, observed) => {
    expect(compareServerIdentity(remembered(), observed)).toBe('unverifiable')
  })

  it('treats only rollback and replacement as divergence', () => {
    expect(isDivergence('rollback')).toBe(true)
    expect(isDivergence('replaced')).toBe(true)
    expect(isDivergence('ok')).toBe(false)
    expect(isDivergence('first-contact')).toBe(false)
    // Unverifiable is degraded, not divergence (do not declare data loss).
    expect(isDivergence('unverifiable')).toBe(false)
  })
})

describe('rememberServerIdentity', () => {
  it('adopts the server identity on first contact', () => {
    expect(rememberServerIdentity(null, { siteEpoch: EPOCH_A, acceptedChanges: 7 })).toEqual({
      siteEpoch: EPOCH_A,
      maxAcceptedChanges: 7,
    })
  })

  it('raises the high-water mark as the server moves forward', () => {
    expect(rememberServerIdentity(remembered(), { siteEpoch: EPOCH_A, acceptedChanges: 160 })).toEqual({
      siteEpoch: EPOCH_A,
      maxAcceptedChanges: 160,
    })
  })

  /** Must not fold a rollback into memory — that would clear divergence on the next compare. */
  it('does NOT lower the high-water mark when the server regresses', () => {
    expect(rememberServerIdentity(remembered(), { siteEpoch: EPOCH_A, acceptedChanges: 3 })).toEqual(
      remembered(),
    )
  })

  it('does NOT adopt a replacement epoch', () => {
    expect(rememberServerIdentity(remembered(), { siteEpoch: EPOCH_B, acceptedChanges: 900 })).toEqual(
      remembered(),
    )
  })

  it('keeps the memory intact against a server that reports nothing', () => {
    expect(rememberServerIdentity(remembered(), null)).toEqual(remembered())
    expect(rememberServerIdentity(null, null)).toBeNull()
  })

  it('stays diverged across repeated observations of the shrunken server', () => {
    let memory = remembered()
    for (let i = 0; i < 5; i++) {
      const observed = { siteEpoch: EPOCH_A, acceptedChanges: 40 + i }
      expect(compareServerIdentity(memory, observed)).toBe('rollback')
      memory = rememberServerIdentity(memory, observed)!
    }
    expect(memory.maxAcceptedChanges).toBe(100)
  })
})

describe('adoptServerIdentity', () => {
  it('takes the observed identity as the new truth', () => {
    expect(adoptServerIdentity({ siteEpoch: EPOCH_B, acceptedChanges: 12 })).toEqual({
      siteEpoch: EPOCH_B,
      maxAcceptedChanges: 12,
    })
  })

  it('clears a divergence once — and only once it is called', () => {
    const observed = { siteEpoch: EPOCH_B, acceptedChanges: 12 }
    expect(compareServerIdentity(remembered(), observed)).toBe('replaced')
    expect(compareServerIdentity(adoptServerIdentity(observed), observed)).toBe('ok')
  })

  it('refuses to adopt an identity the server did not report', () => {
    expect(adoptServerIdentity(null)).toBeNull()
    expect(adoptServerIdentity({ acceptedChanges: 5 })).toBeNull()
  })
})

describe("the workstation's own count (ADR 0020)", () => {
  const mine = (own: number) => remembered({ maxDeviceAcceptedChanges: own })

  it('reports a rollback when this workstation lost changes, though the facility count is back up', () => {
    // A colleague pushed the facility's count back above the mark after the restore.
    const observed = { siteEpoch: EPOCH_A, acceptedChanges: 120, deviceAcceptedChanges: 7 }

    expect(compareServerIdentity(remembered(), observed)).toBe('ok')
    expect(compareServerIdentity(mine(9), observed)).toBe('rollback')
  })

  it('accepts its own count standing still or moving forward', () => {
    const at = (own: number) => ({
      siteEpoch: EPOCH_A,
      acceptedChanges: 100,
      deviceAcceptedChanges: own,
    })

    expect(compareServerIdentity(mine(9), at(9))).toBe('ok')
    expect(compareServerIdentity(mine(9), at(12))).toBe('ok')
  })

  it('reads the facility count alone from a server that does not report the own one', () => {
    expect(compareServerIdentity(mine(9), { siteEpoch: EPOCH_A, acceptedChanges: 100 })).toBe('ok')
    expect(compareServerIdentity(mine(9), { siteEpoch: EPOCH_A, acceptedChanges: 99 })).toBe('rollback')
  })

  it('adopts the own count the first time a server reports it, then keeps its high-water mark', () => {
    const first = rememberServerIdentity(remembered(), {
      siteEpoch: EPOCH_A,
      acceptedChanges: 100,
      deviceAcceptedChanges: 4,
    })
    const later = rememberServerIdentity(first, { siteEpoch: EPOCH_A, acceptedChanges: 110 })

    expect(first).toEqual(mine(4))
    expect(later).toEqual({ ...mine(4), maxAcceptedChanges: 110 })
  })

  it('takes the own count with the rest when adopting', () => {
    expect(
      adoptServerIdentity({ siteEpoch: EPOCH_B, acceptedChanges: 3, deviceAcceptedChanges: 1 }),
    ).toEqual({ siteEpoch: EPOCH_B, maxAcceptedChanges: 3, maxDeviceAcceptedChanges: 1 })
  })
})
