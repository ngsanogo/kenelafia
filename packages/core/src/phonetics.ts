/**
 * Patient-identity text primitives: normalize, French phonetic key, Jaro-Winkler.
 * Deterministic; feed indexed derived fields (dedup thresholds elsewhere; never blocking).
 */

/** Removes diacritics (é→e, ç→c, ï→i…) without changing case. */
export function stripDiacritics(input: string): string {
  return input.normalize('NFD').replace(/[̀-ͯ]/g, '')
}

/**
 * Precomposed African Latin letters → ASCII before `[a-z]` filtering (NFD does not decompose them).
 */
const AFRICAN_LATIN: Record<string, string> = {
  ɲ: 'n',
  Ɲ: 'n',
  ŋ: 'n',
  Ŋ: 'n',
  ɔ: 'o',
  Ɔ: 'o',
  ɛ: 'e',
  Ɛ: 'e',
  ɗ: 'd',
  Ɗ: 'd',
  ɓ: 'b',
  Ɓ: 'b',
  ƴ: 'y',
  Ƴ: 'y',
  ʼ: ' ',
}
function foldAfricanLatin(input: string): string {
  let out = ''
  for (const ch of input) out += AFRICAN_LATIN[ch] ?? ch
  return out
}

/** Name for indexing: fold diacritics/African Latin, lower, strip non-letters, collapse spaces. */
export function normalizeName(input: string): string {
  return foldAfricanLatin(stripDiacritics(input).toLowerCase())
    .replace(/['’-]/g, ' ')
    .replace(/[^a-z ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Keeps only the digits (heterogeneous phone numbers → comparable key). */
export function onlyDigits(input: string): string {
  return input.replace(/\D+/g, '')
}

const WA_COUNTRY_CODES = [
  '223', // default regional table
  '221', // Senegal
  '225', // Côte d'Ivoire
  '226', // Burkina Faso
  '227', // Niger
  '228', // Togo
  '229', // Benin
  '224', // Guinea
  '220', // Gambia
  '245', // Guinea-Bissau
  '222', // Mauritania
]

/**
 * National comparison key: `+223 06…`, `00223 06…` and `06…` → `06112233`. Strip `00` then a
 * known country code only when ≥ 7 local digits remain (never truncate an 8-digit local number).
 */
export function nationalPhone(input: string): string {
  let d = onlyDigits(input).replace(/^00/, '')
  for (const cc of WA_COUNTRY_CODES) {
    if (d.startsWith(cc) && d.length > cc.length + 6) {
      d = d.slice(cc.length)
      break
    }
  }
  return d
}

// Soundex-style consonant classes (adapted: reduced to sound, not spelling).
const SOUNDEX_MAP: Record<string, string> = {
  b: '1',
  p: '1',
  f: '1',
  v: '1',
  c: '2',
  g: '2',
  j: '2',
  k: '2',
  q: '2',
  s: '2',
  x: '2',
  z: '2',
  d: '3',
  t: '3',
  l: '4',
  m: '5',
  n: '5',
  r: '6',
}

/**
 * French phonetic key (Soundex-FR): initial + 3 consonant codes. Matching index only —
 * never an automatic decision.
 */
export function phoneticKeyFr(name: string): string {
  let s = normalizeName(name).replace(/ /g, '')
  if (!s) return ''
  s = s
    .replace(/ph/g, 'f')
    .replace(/gu([ie])/g, 'g$1')
    .replace(/qu/g, 'k')
    .replace(/q/g, 'k')
    .replace(/ch/g, 'x')
    .replace(/gn/g, 'n')
    .replace(/[hwy]/g, '')
  if (!s) return ''

  const first = s[0]
  let code = ''
  let prev = SOUNDEX_MAP[first] ?? ''
  for (let i = 1; i < s.length && code.length < 3; i++) {
    const c = SOUNDEX_MAP[s[i]]
    if (c && c !== prev) code += c
    prev = c ?? ''
  }
  return (first + code.padEnd(3, '0')).toUpperCase()
}

/**
 * Per-token phonetic keys (deduplicated). A single key on the whole name misses particle /
 * order variants; the index queries "at least one token in common".
 */
export function phoneticTokens(...names: string[]): string[] {
  const set = new Set<string>()
  for (const name of names) {
    for (const token of normalizeName(name).split(' ').filter(Boolean)) {
      const key = phoneticKeyFr(token)
      if (key) set.add(key)
    }
  }
  return [...set]
}

/** Jaro-Winkler ∈ [0,1] on already-normalized inputs. */
export function jaroWinkler(a: string, b: string): number {
  // Empty names are not similar — equality would otherwise score `('', '')` as 1.
  if (!a.length || !b.length) return 0
  if (a === b) return 1

  const matchDistance = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1)
  const aMatches = new Array<boolean>(a.length).fill(false)
  const bMatches = new Array<boolean>(b.length).fill(false)

  let matches = 0
  for (let i = 0; i < a.length; i++) {
    const start = Math.max(0, i - matchDistance)
    const end = Math.min(i + matchDistance + 1, b.length)
    for (let j = start; j < end; j++) {
      if (bMatches[j] || a[i] !== b[j]) continue
      aMatches[i] = true
      bMatches[j] = true
      matches++
      break
    }
  }
  if (matches === 0) return 0

  let transpositions = 0
  let k = 0
  for (let i = 0; i < a.length; i++) {
    if (!aMatches[i]) continue
    while (!bMatches[k]) k++
    if (a[i] !== b[k]) transpositions++
    k++
  }
  transpositions /= 2

  const m = matches
  const jaro = (m / a.length + m / b.length + (m - transpositions) / m) / 3

  let prefix = 0
  for (let i = 0; i < Math.min(4, a.length, b.length); i++) {
    if (a[i] === b[i]) prefix++
    else break
  }
  return jaro + prefix * 0.1 * (1 - jaro)
}
