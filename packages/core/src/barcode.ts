/**
 * Code 39 barcode encoder for the patient card — PURE, zero-dependency, offline.
 *
 * Code 39 (a.k.a. Code 3 of 9) is chosen over QR deliberately: it is trivially and reliably
 * implementable from its canonical table (no Reed-Solomon, no masking), it encodes the uppercase
 * alphanumeric identifiers this app issues (record numbers like `CSK-26A0042K`, a NINA), and it needs
 * no bundled library — the barcode is rendered as inline SVG rectangles from the module widths below.
 *
 * ⚠️ Scannability rests on the canonical Code 39 pattern table. A structural invariant (every glyph is
 * 9 elements with exactly 3 wide) and an encode↔decode round-trip guard the logic; validate against a
 * real scanner before relying on it operationally. The card always prints the human-readable id too.
 */

/**
 * Canonical Code 39 glyphs. Each is 9 elements, bar/space ALTERNATING starting with a BAR
 * (5 bars + 4 spaces); `w` = wide, `n` = narrow; exactly 3 of the 9 are wide. `*` is the start/stop.
 */
const CODE39: Readonly<Record<string, string>> = {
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
  '.': 'wwnnnnwnn',
  ' ': 'nwwnnnwnn',
  $: 'nwnwnwnnn',
  '/': 'nwnwnnnwn',
  '+': 'nwnnnwnwn',
  '%': 'nnnwnwnwn',
  '*': 'nwnnwnwnn',
}

/** The characters Code 39 can encode (the `*` start/stop is added by the encoder, not part of a payload). */
export const CODE39_ALPHABET = Object.keys(CODE39)
  .filter((c) => c !== '*')
  .join('')

const REVERSE_CODE39: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(CODE39).map(([char, pattern]) => [pattern, char]),
)

/** Uppercases and drops any character Code 39 cannot encode (so a rendered code is always valid). */
export function toCode39Payload(raw: string): string {
  return [...raw.toUpperCase()].filter((c) => c !== '*' && Object.hasOwn(CODE39, c)).join('')
}

function glyphModules(pattern: string, wide: number): number[] {
  return [...pattern].map((e) => (e === 'w' ? wide : 1))
}

/**
 * Encodes `text` into Code 39 MODULE WIDTHS: positive integers for bars and spaces ALTERNATING,
 * starting with a bar (index 0 = bar, 1 = space, …). Wraps the payload in `*…*` and inserts a narrow
 * space between glyphs. Narrow = 1 module, wide = `wide` modules. The payload is sanitized first.
 */
export function encodeCode39(text: string, opts: { wide?: number } = {}): number[] {
  const wide = opts.wide ?? 3
  const payload = toCode39Payload(text)
  const glyphs = ['*', ...payload, '*']
  const modules: number[] = []
  glyphs.forEach((g, i) => {
    modules.push(...glyphModules(CODE39[g], wide))
    // Inter-glyph gap: one narrow SPACE. A glyph ends on a bar and the next starts on a bar, so the
    // gap keeps the whole sequence strictly bar/space-alternating.
    if (i < glyphs.length - 1) modules.push(1)
  })
  return modules
}

/**
 * Decodes Code 39 module widths back to text — the inverse of {@link encodeCode39}, used to prove the
 * encoding is invertible (round-trip test). Returns the payload WITHOUT the `*` delimiters. Throws on a
 * malformed stream (wrong length, unknown glyph, missing start/stop).
 */
export function decodeCode39(modules: readonly number[], opts: { wide?: number } = {}): string {
  const wide = opts.wide ?? 3
  const threshold = (1 + wide) / 2
  const cls = (m: number) => (m >= threshold ? 'w' : 'n')
  // Each glyph is 9 modules; glyphs are separated by 1 gap module → length = 10*glyphs - 1.
  if ((modules.length + 1) % 10 !== 0) throw new Error('Code 39: malformed module stream.')
  const glyphCount = (modules.length + 1) / 10
  const chars: string[] = []
  for (let g = 0; g < glyphCount; g++) {
    const start = g * 10
    const pattern = modules
      .slice(start, start + 9)
      .map(cls)
      .join('')
    const char = REVERSE_CODE39[pattern]
    if (char === undefined) throw new Error(`Code 39: unknown glyph "${pattern}".`)
    chars.push(char)
  }
  if (chars[0] !== '*' || chars[chars.length - 1] !== '*') {
    throw new Error('Code 39: missing start/stop delimiter.')
  }
  return chars.slice(1, -1).join('')
}
