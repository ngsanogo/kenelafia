import { describe, expect, it } from 'vitest'
import {
  jaroWinkler,
  nationalPhone,
  normalizeName,
  onlyDigits,
  phoneticKeyFr,
  phoneticTokens,
  stripDiacritics,
} from './phonetics'

describe('phonetics FR', () => {
  it('normalizes: no accents, lowercase, smoothed punctuation', () => {
    expect(stripDiacritics('Traoré')).toBe('Traore')
    expect(normalizeName('  Coulibaly-Traoré ')).toBe('coulibaly traore')
    expect(normalizeName("N'Diaye")).toBe('n diaye')
  })

  it('extracts the digits from a heterogeneous phone number', () => {
    expect(onlyDigits('+223 00 12 34 56')).toBe('22300123456')
  })

  it('brings close spellings together via the phonetic key', () => {
    // frequent variants of the same surname
    expect(phoneticKeyFr('Traore')).toBe(phoneticKeyFr('Traoré'))
    expect(phoneticKeyFr('Coulibaly').length).toBe(4)
  })

  it('Jaro-Winkler: 1 if identical, high if close, low if distant', () => {
    expect(jaroWinkler('traore', 'traore')).toBe(1)
    expect(jaroWinkler('traore', 'traoure')).toBeGreaterThan(0.9)
    expect(jaroWinkler('traore', 'diallo')).toBeLessThan(0.6)
  })

  it('Jaro-Winkler: two empty strings are NOT similar (no false duplicate)', () => {
    expect(jaroWinkler('', '')).toBe(0)
    expect(jaroWinkler('traore', '')).toBe(0)
  })

  it('folds extended Latin letters instead of dropping them', () => {
    expect(normalizeName('Ɲaman')).toBe('naman')
    expect(normalizeName('Sɛnu')).toBe('senu')
    expect(normalizeName('Ɔusmane')).toBe('ousmane')
    expect(normalizeName('Ŋolo')).toBe('nolo')
  })

  /**
   * EVERY row of the fold table, both cases, one assertion each: these are precomposed letters
   * that NFD cannot decompose, so a row silently reverting to `undefined` would not mangle the
   * name visibly. It would be dropped by the `[^a-z ]` filter one line later, and `Cɔnaté` would
   * index as `cnate` — the patient simply not found by their own name, with no error anywhere.
   */
  it('folds every grapheme of the extended-Latin table, in both cases', () => {
    const FOLDS: readonly [string, string][] = [
      ['ɲ', 'n'],
      ['Ɲ', 'n'],
      ['ŋ', 'n'],
      ['Ŋ', 'n'],
      ['ɔ', 'o'],
      ['Ɔ', 'o'],
      ['ɛ', 'e'],
      ['Ɛ', 'e'],
      ['ɗ', 'd'],
      ['Ɗ', 'd'],
      ['ɓ', 'b'],
      ['Ɓ', 'b'],
      ['ƴ', 'y'],
      ['Ƴ', 'y'],
    ]
    for (const [grapheme, ascii] of FOLDS) {
      // Framed by two plain letters so a DROPPED grapheme is distinguishable from a folded one.
      expect(normalizeName(`a${grapheme}a`), grapheme).toBe(`a${ascii}a`)
    }
    // The modifier apostrophe folds to a SPACE, not to a letter: `N'Diaye` must stay two tokens,
    // which is what lets `phoneticTokens` keep a particle name matchable.
    expect(normalizeName('Nʼdiaye')).toBe('n diaye')
  })

  it('never emits the literal string "undefined" for a name reduced to empty', () => {
    // "Y"/"W"/"H" become empty after removing silent letters → must return '', not "UNDEFINED000"
    for (const n of ['Y', 'W', 'H', 'Hwy']) {
      expect(phoneticKeyFr(n)).toBe('')
    }
  })
})

/**
 * `nationalPhone` is the phone COMPARISON KEY for patient deduplication. In the field the same
 * number is written half a dozen ways; if the key does not fold them together, the same patient
 * gets a second chart. If it folds too aggressively, two different people look like one.
 *
 * Expected values below are written by hand from the documented rule, never by running the code.
 */
describe('nationalPhone — the same number, however it was typed', () => {
  it('folds the international spellings of one regional number onto one key', () => {
    // A number nobody holds: none of Mali's plan begins with 0. One zero, not two: a bare number
    // that opens with 00 reads as the access prefix.
    expect(nationalPhone('+223 06 11 22 33')).toBe('06112233')
    expect(nationalPhone('00223 06112233')).toBe('06112233')
    expect(nationalPhone('06 11 22 33')).toBe('06112233')
    expect(nationalPhone('(223) 06-11-22-33')).toBe('06112233')
    expect(nationalPhone('223 06 11 22 33')).toBe('06112233')
  })

  it('never eats the head of a plain 8-digit local number that happens to start like a code', () => {
    // 22376112 is a LOCAL number beginning with the digits 223. Stripping it would leave 76112
    // and match a different patient. The rule (strip only if ≥ 7 digits remain) is what saves it.
    expect(nationalPhone('22376112')).toBe('22376112')
    expect(nationalPhone('22112233')).toBe('22112233') // 221 = Senegal, same trap
  })

  it('leaves a country code it does not know completely alone', () => {
    // +33 (France) is not in the regional dialing table: dropping it would be a guess. The number
    // is from a block the French regulator keeps for fiction and never assigns.
    expect(nationalPhone('+33 6 39 98 12 34')).toBe('33639981234')
  })

  it('keeps a significant national leading zero, but drops the 00 access prefix', () => {
    expect(nationalPhone('0033639981234')).toBe('33639981234') // 00 = access prefix, removed
    expect(nationalPhone('06112233')).toBe('06112233') // single 0 = national, kept
  })

  it('yields an empty key for something that holds no number', () => {
    // Empty must NOT be a key two patients can share, so callers can test it before comparing.
    expect(nationalPhone('')).toBe('')
    expect(nationalPhone('inconnu')).toBe('')
    expect(nationalPhone('   ')).toBe('')
  })

  it('folds the other regional codes the table declares', () => {
    expect(nationalPhone('+225 00 12 34 56')).toBe('00123456') // Côte d'Ivoire
    expect(nationalPhone('+226 00 12 34 56')).toBe('00123456') // Burkina Faso
    expect(nationalPhone('+227 00 12 34 56')).toBe('00123456') // Niger
  })

  /**
   * EVERY code in the table, not a sample: a row that quietly stops being recognised does not
   * fail visibly — the number keeps its country code, so `+22800123456` and `00123456` become two
   * different keys and the same patient gets a second chart.
   */
  it('strips every dialing code the table declares', () => {
    const CODES = ['223', '221', '225', '226', '227', '228', '229', '224', '220', '245', '222']
    for (const cc of CODES) {
      expect(nationalPhone(`+${cc} 00 12 34 56`), cc).toBe('00123456')
      // Same number reached through the 00 access prefix — one key, either spelling.
      expect(nationalPhone(`00${cc}00123456`), cc).toBe('00123456')
    }
  })
})

/**
 * `phoneticTokens` is what the matching pool queries ("at least one phonetic token in common").
 * Also untested. It exists because a single key over the whole concatenated name MISSES the most
 * frequent name duplicates: a particle added or removed, or the order reversed.
 */
describe('phoneticTokens — compound and particle names still find each other', () => {
  it('gives a name its per-token keys, not one key for the whole string', () => {
    const compound = phoneticTokens('Ba Diallo')
    expect(compound).toHaveLength(2)
    // Stated behaviourally: EACH half, searched on its own, must share a key with the compound —
    // otherwise "Diallo" alone never reaches the chart filed as "Ba Diallo".
    for (const half of ['Ba', 'Diallo']) {
      expect(
        phoneticTokens(half).some((t) => compound.includes(t)),
        half,
      ).toBe(true)
    }
    // And the whole-string key is NOT one of them — that collapse is the bug this function exists
    // to avoid.
    expect(compound).not.toContain(phoneticKeyFr('BaDiallo'))
  })

  it('reversing the order of a compound name yields the SAME set of keys', () => {
    // The single most frequent duplicate in the field: the two halves entered the other way round.
    expect([...phoneticTokens('Sow Diop')].sort()).toEqual([...phoneticTokens('Diop Sow')].sort())
  })

  it('adding or dropping a particle keeps a token in common, so the match survives', () => {
    const withParticle = phoneticTokens("N'Diaye Awa")
    const without = phoneticTokens('Diaye Awa')
    expect(withParticle.some((t) => without.includes(t))).toBe(true)
  })

  it('merges several fields into ONE deduplicated key set', () => {
    const both = phoneticTokens('Traoré', 'Awa')
    expect(both).toEqual(expect.arrayContaining(phoneticTokens('Traoré')))
    expect(both).toEqual(expect.arrayContaining(phoneticTokens('Awa')))
    expect(new Set(both).size).toBe(both.length) // deduplicated
  })

  it('emits nothing for a name that carries no letters — never an empty key to match on', () => {
    // An empty key shared by two records would make every dataless patient a duplicate of
    // every other. The filter that drops falsy keys is what prevents that.
    expect(phoneticTokens('')).toEqual([])
    expect(phoneticTokens('   ')).toEqual([])
    expect(phoneticTokens('123')).toEqual([])
  })
})

/**
 * Jaro-Winkler ordering. The absolute scores are a tuned heuristic nobody should pin, but the
 * ORDER between pairs is the actual contract: a closer pair must always score higher.
 */
describe('jaroWinkler — the ordering that deduplication relies on', () => {
  it('ranks an accent difference above a different name entirely', () => {
    const accent = jaroWinkler(normalizeName('Traoré'), normalizeName('Traore'))
    const other = jaroWinkler(normalizeName('Traoré'), normalizeName('Diallo'))
    expect(accent).toBe(1) // normalization already folded them
    expect(other).toBeLessThan(0.6)
    expect(accent).toBeGreaterThan(other)
  })

  it('rewards a shared prefix — a truncated entry stays close to its full form', () => {
    // "Konat" typed in a hurry must stay near "Konate", and further from an unrelated name.
    const truncated = jaroWinkler('konat', 'konate')
    const unrelated = jaroWinkler('konat', 'sidibe')
    expect(truncated).toBeGreaterThan(0.9)
    expect(truncated).toBeGreaterThan(unrelated)
  })

  it('is symmetric — the order of the two records must not change the verdict', () => {
    // Otherwise "is A a duplicate of B" and "is B a duplicate of A" could disagree.
    for (const [a, b] of [
      ['diallo', 'dialo'],
      ['traore', 'toure'],
      ['konate', 'kone'],
    ] as const) {
      expect(jaroWinkler(a, b)).toBeCloseTo(jaroWinkler(b, a), 10)
    }
  })

  it('refuses to call two nameless records similar', () => {
    expect(jaroWinkler('', '')).toBe(0)
    expect(jaroWinkler('diallo', '')).toBe(0)
    expect(jaroWinkler('', 'diallo')).toBe(0)
  })

  it('scores nothing for two names sharing not one letter', () => {
    expect(jaroWinkler('abc', 'xyz')).toBe(0)
  })
})

/**
 * Jaro-Winkler against its PUBLISHED definition.
 *
 * Everything above pins ordering, which is what deduplication consumes. But the arithmetic itself
 * was still free to drift: ~90 mutants survived inside the loop, the transposition count and the
 * prefix bonus. Ordering assertions cannot catch a formula that is wrong by a constant.
 *
 * These are the canonical worked examples from the literature, recomputed by hand here so the
 * expected value comes from the ALGORITHM, never from this implementation:
 *
 *   martha / marhta — 6 matches, one transposition (th↔ht), common prefix 3
 *     jaro = (6/6 + 6/6 + 5/6) / 3            = 0.944444…
 *     jw   = jaro + 3 × 0.1 × (1 − jaro)      = 0.961111…
 *
 *   dixon / dickson — 4 matches (d, i, o, n), no transposition, common prefix 2
 *     jaro = (4/5 + 4/7 + 4/4) / 3            = 0.790476…
 *     jw   = jaro + 2 × 0.1 × (1 − jaro)      = 0.832381…
 */
describe('jaroWinkler — the published formula, digit for digit', () => {
  it('reproduces the textbook martha/marhta score', () => {
    expect(jaroWinkler('martha', 'marhta')).toBeCloseTo(0.961111, 5)
  })

  it('reproduces the textbook dixon/dickson score', () => {
    expect(jaroWinkler('dixon', 'dickson')).toBeCloseTo(0.832381, 5)
  })

  it('gives 1 only for a true identity, and applies no prefix bonus beyond four characters', () => {
    expect(jaroWinkler('diallo', 'diallo')).toBe(1)
    // Prefix is capped at 4: 'diallox' vs 'dialloy' share 6 leading characters but only 4 count.
    // jaro = (6/7 + 6/7 + 6/6)/3 = 0.904762… ; jw = jaro + 4 × 0.1 × (1 − jaro) = 0.942857…
    expect(jaroWinkler('diallox', 'dialloy')).toBeCloseTo(0.942857, 5)
  })

  it('counts a swapped pair as ONE transposition, not two', () => {
    // 'abcd' vs 'abdc': 4 matches, 2 half-transpositions → 1, common prefix 2.
    //   jaro = (4/4 + 4/4 + 3/4) / 3        = 0.916666…
    //   jw   = jaro + 2 × 0.1 × (1 − jaro)  = 0.933333…
    expect(jaroWinkler('abcd', 'abdc')).toBeCloseTo(0.933333, 5)
  })

  it('honours the match WINDOW — far-apart letters are not matches at all', () => {
    // The window is floor(max(len)/2) − 1, which is ZERO for two-character strings, so the letters
    // have to sit at the same index to match — none do here, so the score is 0, not a swap's 0.83.
    // The same rule is what stops two short unrelated names from looking like a duplicate.
    expect(jaroWinkler('ab', 'ba')).toBe(0)
    // Widen the strings and the very same swap becomes visible again.
    expect(jaroWinkler('abcde', 'bacde')).toBeGreaterThan(0.9)
  })
})

/**
 * The consonant classes of `phoneticKeyFr`, one assertion per letter: a row that changes class
 * does not throw and does not look wrong, it just moves a name into a different bucket, so
 * `Diallo` and `Jallo` stop landing in the same matching pool and the duplicate is never proposed.
 * The keys below are written by hand from the documented rule (initial letter + three consonant
 * codes, vowels break repetition), never by running the code.
 */
describe('phoneticKeyFr — the consonant classes, row by row', () => {
  const CLASSES: readonly [string, string][] = [
    ['b', '1'],
    ['p', '1'],
    ['f', '1'],
    ['v', '1'],
    ['c', '2'],
    ['g', '2'],
    ['j', '2'],
    ['k', '2'],
    ['q', '2'],
    ['s', '2'],
    ['x', '2'],
    ['z', '2'],
    ['d', '3'],
    ['t', '3'],
    ['l', '4'],
    ['m', '5'],
    ['n', '5'],
    ['r', '6'],
  ]

  it('codes each consonant into its own class', () => {
    for (const [letter, code] of CLASSES) {
      // `a` + letter: the initial is kept verbatim, so the single code is the letter's class.
      expect(phoneticKeyFr(`a${letter}`), letter).toBe(`A${code}00`)
    }
  })

  it('collapses a repeated class but lets a vowel break the repetition', () => {
    // b and p are both class 1: `abpa` codes once, `abap` codes twice.
    expect(phoneticKeyFr('abpa')).toBe('A100')
    expect(phoneticKeyFr('abap')).toBe('A110')
  })

  it('stops at three codes, however long the name is', () => {
    expect(phoneticKeyFr('abadalama')).toBe('A134')
  })

  it('applies the digraph rules before coding, not after', () => {
    // ph→f (class 1), qu→k and q→k (class 2), ch→x (class 2), gn→n (class 5), gu+i/e keeps g.
    expect(phoneticKeyFr('apha')).toBe('A100')
    expect(phoneticKeyFr('aqua')).toBe('A200')
    expect(phoneticKeyFr('aqa')).toBe('A200')
    expect(phoneticKeyFr('acha')).toBe('A200')
    expect(phoneticKeyFr('agna')).toBe('A500')
    expect(phoneticKeyFr('aguile')).toBe('A240')
  })

  it('drops the silent letters h, w and y wherever they sit', () => {
    expect(phoneticKeyFr('bahawaya')).toBe('B000')
    // Removed BEFORE coding, so they never break a repetition either.
    expect(phoneticKeyFr('abhb')).toBe('A100')
  })
})
