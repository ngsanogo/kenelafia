import { describe, expect, it } from 'vitest'
import { DAMM36_ALPHABET, DAMM36_TABLE, dammChecksum } from './damm36'

const ORDER = 36
const INDICES = Array.from({ length: ORDER }, (_, i) => i)

/** Exhaustive TA-quasigroup proof of the operation table, then behavioural detection checks. */
describe('order-36 Damm quasigroup (the transposition-resistance proof)', () => {
  it('uses the exact 36-symbol alphabet, all within [0-9A-Z]', () => {
    expect(DAMM36_ALPHABET).toHaveLength(ORDER)
    expect(new Set(DAMM36_ALPHABET).size).toBe(ORDER) // no duplicate symbols
    expect(DAMM36_ALPHABET).toMatch(/^[0-9A-Z]+$/)
  })

  it('is a Latin square (a quasigroup): every row and every column is a permutation of 0..35', () => {
    expect(DAMM36_TABLE).toHaveLength(ORDER)
    for (const x of INDICES) {
      expect(DAMM36_TABLE[x]).toHaveLength(ORDER)
      expect(new Set(DAMM36_TABLE[x]).size).toBe(ORDER) // row x is a permutation
      expect(new Set(INDICES.map((y) => DAMM36_TABLE[y][x])).size).toBe(ORDER) // column x is a permutation
    }
  })

  it('is totally anti-symmetric — condition (i): (c*x)*y = (c*y)*x ⟹ x = y (catches interior transpositions)', () => {
    // Collect counterexamples then assert once (vitest/no-conditional-expect); empty = proof over 36³.
    const violations: [number, number, number][] = []
    for (const c of INDICES) {
      for (const x of INDICES) {
        for (const y of INDICES) {
          if (x !== y && DAMM36_TABLE[DAMM36_TABLE[c][x]][y] === DAMM36_TABLE[DAMM36_TABLE[c][y]][x]) {
            violations.push([c, x, y])
          }
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('is totally anti-symmetric — condition (ii): x*y = y*x ⟹ x = y (catches a leading transposition)', () => {
    const violations: [number, number][] = []
    for (const x of INDICES) {
      for (const y of INDICES) {
        if (x !== y && DAMM36_TABLE[x][y] === DAMM36_TABLE[y][x]) {
          violations.push([x, y])
        }
      }
    }
    expect(violations).toEqual([])
  })
})

/** Deterministic LCG payloads — `Math.random` is banned and non-reproducible. */
function lcg(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff
    return state
  }
}

function randomPayload(next: () => number): string {
  const length = 5 + (next() % 8) // 5..12 characters
  let out = ''
  for (let i = 0; i < length; i++) out += DAMM36_ALPHABET[next() % ORDER]
  return out
}

describe('dammChecksum error detection', () => {
  it('produces a single character from the alphabet', () => {
    expect(dammChecksum('CSK260016')).toHaveLength(1)
    expect(DAMM36_ALPHABET).toContain(dammChecksum('CSK260016'))
  })

  it('detects every single-character substitution (2000 payloads)', () => {
    const next = lcg(1)
    for (let t = 0; t < 2000; t++) {
      const payload = randomPayload(next)
      const base = dammChecksum(payload)
      const pos = next() % payload.length
      let replacement = DAMM36_ALPHABET[next() % ORDER]
      while (replacement === payload[pos]) replacement = DAMM36_ALPHABET[next() % ORDER]
      const mutated = payload.slice(0, pos) + replacement + payload.slice(pos + 1)
      expect(dammChecksum(mutated)).not.toBe(base)
    }
  })

  it('detects every adjacent transposition of two distinct characters (2000 payloads)', () => {
    const next = lcg(2)
    let transpositionsChecked = 0
    for (let t = 0; t < 2000; t++) {
      const payload = randomPayload(next)
      const base = dammChecksum(payload)
      const pos = next() % (payload.length - 1)
      if (payload[pos] === payload[pos + 1]) continue // same-character swap is a no-op
      const swapped = payload.slice(0, pos) + payload[pos + 1] + payload[pos] + payload.slice(pos + 2)
      expect(dammChecksum(swapped)).not.toBe(base)
      transpositionsChecked++
    }
    expect(transpositionsChecked).toBeGreaterThan(1500) // assertion ran, not skipped away
  })

  it('rejects a character outside the alphabet rather than silently skipping it', () => {
    expect(() => dammChecksum('CSK-260016')).toThrow(/not in the 36-symbol alphabet/) // '-' is not a symbol
    expect(() => dammChecksum('csk260016')).toThrow(/not in the 36-symbol alphabet/) // lower case not in alphabet
  })
})
