import { describe, it, expect } from 'vitest'
import { encodeCode39, decodeCode39, toCode39Payload, CODE39_ALPHABET } from './barcode'

describe('Code 39 table integrity', () => {
  it('every encodable character round-trips through encode → decode', () => {
    // Invertibility only — encode/decode share one table; the oracle below pins canonical patterns.
    const payload = CODE39_ALPHABET
    expect(decodeCode39(encodeCode39(payload))).toBe(payload)
  })

  it('every glyph is 9 elements with exactly 3 wide (Code 39 invariant)', () => {
    for (const c of CODE39_ALPHABET) {
      const modules = encodeCode39(c, { wide: 3 })
      const glyph = modules.slice(10, 19)
      expect(glyph, c).toHaveLength(9)
      expect(
        glyph.filter((m) => m === 3),
        `${c} wide count`,
      ).toHaveLength(3)
    }
  })
})

describe('Code 39 canonical patterns (external oracle)', () => {
  /** Independent Code 39 oracle (`n`/`w`) — round-trip alone cannot catch a swapped glyph. */
  const CANONICAL: Record<string, string> = {
    '0': 'nnnwwnwnn',
    '1': 'wnnwnnnnw',
    '2': 'nnwwnnnnw',
    '3': 'wnwwnnnnn',
    '4': 'nnnwwnnnw',
    '5': 'wnnwwnnnn',
    '6': 'nnwwwnnnn',
    '7': 'nnnwnnwnw',
    '8': 'wnnwnnwnn',
    '9': 'nnwwnnwnn',
    A: 'wnnnnwnnw',
    B: 'nnwnnwnnw',
    C: 'wnwnnwnnn',
    D: 'nnnnwwnnw',
    E: 'wnnnwwnnn',
    F: 'nnwnwwnnn',
    G: 'nnnnnwwnw',
    H: 'wnnnnwwnn',
    I: 'nnwnnwwnn',
    J: 'nnnnwwwnn',
    K: 'wnnnnnnww',
    L: 'nnwnnnnww',
    M: 'wnwnnnnwn',
    N: 'nnnnwnnww',
    O: 'wnnnwnnwn',
    P: 'nnwnwnnwn',
    Q: 'nnnnnnwww',
    R: 'wnnnnnwwn',
    S: 'nnwnnnwwn',
    T: 'nnnnwnwwn',
    U: 'wwnnnnnnw',
    V: 'nwwnnnnnw',
    W: 'wwwnnnnnn',
    X: 'nwnnwnnnw',
    Y: 'wwnnwnnnn',
    Z: 'nwwnwnnnn',
    '-': 'nwnnnnwnw',
    '*': 'nwnnwnwnn',
  }
  const toModules = (pattern: string, wide = 3): number[] =>
    [...pattern].map((e) => (e === 'w' ? wide : 1))

  it.each(Object.keys(CANONICAL).filter((c) => c !== '*'))(
    'encodes "%s" to its canonical Code 39 module widths, wrapped in the canonical start/stop',
    (char) => {
      const modules = encodeCode39(char, { wide: 3 })
      expect(modules.slice(0, 9), `${char}: start delimiter`).toEqual(toModules(CANONICAL['*']))
      expect(modules.slice(10, 19), `${char}: glyph`).toEqual(toModules(CANONICAL[char]))
      expect(modules.slice(20, 29), `${char}: stop delimiter`).toEqual(toModules(CANONICAL['*']))
    },
  )

  it('decodes an independently-built known-good stream to the intended record number', () => {
    // Stream from the oracle table, not encodeCode39.
    const glyphs = ['*', 'C', 'S', 'K', '-', '1', '*']
    const stream: number[] = []
    glyphs.forEach((g, i) => {
      stream.push(...toModules(CANONICAL[g]))
      if (i < glyphs.length - 1) stream.push(1) // inter-glyph narrow gap
    })
    expect(decodeCode39(stream)).toBe('CSK-1')
  })
})

describe('encodeCode39', () => {
  it('wraps the payload in start/stop and alternates bar/space starting with a bar', () => {
    const modules = encodeCode39('A')
    expect(modules).toHaveLength(29)
    expect(decodeCode39(modules)).toBe('A')
  })

  it('sanitizes to the Code 39 alphabet: uppercases, drops unsupported, strips the `*` delimiter', () => {
    expect(toCode39Payload('csk-26a0042k')).toBe('CSK-26A0042K')
    expect(toCode39Payload('NINA#12*34')).toBe('NINA1234') // `#` and `*` dropped
    expect(decodeCode39(encodeCode39('csk-26a0042k'))).toBe('CSK-26A0042K')
  })

  it('honours the wide ratio (a wider bar is `wide` modules)', () => {
    expect(encodeCode39('A', { wide: 2 }).every((m) => m === 1 || m === 2)).toBe(true)
    expect(encodeCode39('A', { wide: 3 }).some((m) => m === 3)).toBe(true)
  })
})

describe('decodeCode39 rejects malformed input', () => {
  it('throws on a wrong-length stream', () => {
    expect(() => decodeCode39([1, 2, 3])).toThrow(/malformed module stream/)
  })
  it('throws when start/stop are missing', () => {
    const good = encodeCode39('AB')
    const inner = good.slice(10, 10 + 9)
    expect(() => decodeCode39(inner)).toThrow(/missing start\/stop delimiter/)
  })
})
