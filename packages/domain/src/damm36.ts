/**
 * Order-36 Damm check character over `[0-9A-Z]`.
 *
 * Detects every single-character substitution and every adjacent transposition of distinct
 * characters — errors clerks make when hand-copying a readable IPP. The body alphabet is
 * `{0-9, A-Z}`, so the quasigroup must be order ≥ 36; a misread check fails closed (reject and
 * re-key), never a silent false accept of the wrong patient.
 *
 * Table: `x * y = σ(x) + y` on `G = Z₂ × Z₂ × Z₃ × Z₃`, with `σ` a complete mapping (Hall–Paige:
 * order-36 needs the product group, not scalar multiplication). Exhaustive TA proof in
 * `damm36.test.ts`.
 */

/** Symbol index `i` (0–35) ↔ character; stays inside the readable-ID structural regex. */
export const DAMM36_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'

const ORDER = 36

/** Decode index 0–35 → `(a, b, c, d)` with `a,b ∈ Z₂`, `c,d ∈ Z₃` (`index = 18a + 9b + 3c + d`). */
function decode(index: number): readonly [number, number, number, number] {
  return [Math.floor(index / 18) % 2, Math.floor(index / 9) % 2, Math.floor(index / 3) % 3, index % 3]
}

/** Encode group coordinates back to a symbol index (inverse of {@link decode}). */
function encode(a: number, b: number, c: number, d: number): number {
  return 18 * a + 9 * b + 3 * c + d
}

/** Complete mapping of the Klein four-group `Z₂ × Z₂`, keyed by `"a,b"` → `[σa, σb]`. */
const KLEIN_COMPLETE_MAPPING: Readonly<Record<string, readonly [number, number]>> = {
  '0,0': [0, 0],
  '0,1': [1, 0],
  '1,0': [1, 1],
  '1,1': [0, 1],
}

/** Complete mapping `σ` of `G`: Klein-four on `(a, b)`, scalar-×2 on each `Z₃` coordinate. */
function sigma(index: number): number {
  const [a, b, c, d] = decode(index)
  const [sa, sb] = KLEIN_COMPLETE_MAPPING[`${a},${b}`]
  return encode(sa, sb, (2 * c) % 3, (2 * d) % 3)
}

/** Group addition on `G` (componentwise, mod 2 on `a,b` and mod 3 on `c,d`). */
function add(x: number, y: number): number {
  const [xa, xb, xc, xd] = decode(x)
  const [ya, yb, yc, yd] = decode(y)
  return encode((xa + ya) % 2, (xb + yb) % 2, (xc + yc) % 3, (xd + yd) % 3)
}

/**
 * Operation table `DAMM36_TABLE[x][y] = σ(x) + y`. Exposed so `damm36.test.ts` verifies the exact
 * table the checksum uses. Not part of the public identity API.
 */
export const DAMM36_TABLE: readonly (readonly number[])[] = Array.from({ length: ORDER }, (_, x) =>
  Array.from({ length: ORDER }, (_, y) => add(sigma(x), y)),
)

/**
 * Damm check character for `payload`: running quasigroup product from identity. Throws if a
 * character is outside {@link DAMM36_ALPHABET} — callers always pass upper-cased `[0-9A-Z]`; failing
 * loudly beats silently skipping a character.
 */
export function dammChecksum(payload: string): string {
  let interim = 0
  for (const symbol of payload) {
    const value = DAMM36_ALPHABET.indexOf(symbol)
    if (value < 0) {
      throw new Error(
        `dammChecksum: character ${JSON.stringify(symbol)} is not in the 36-symbol alphabet`,
      )
    }
    interim = DAMM36_TABLE[interim][value]
  }
  return DAMM36_ALPHABET[interim]
}
