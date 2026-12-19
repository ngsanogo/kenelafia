/**
 * Seeded weighted-random generation of a BACKGROUND antenatal (CPN) cohort for the demo.
 *
 * The curated demo patients are hand-picked to trigger precise scenarios (longitudinal series, HTN /
 * anaemia alerts). They do not, and should not, look like a real active file — so aggregate views
 * (flowsheets, SNIS reports, age pyramids) had no statistically representative test set and a demo
 * shown in a presentation read as a handful of cherry-picked records. This module fills a BACKGROUND
 * cohort whose characteristics follow declared target distributions, WITHOUT touching the curated
 * fixtures (it adds patients, it never rewrites the school cases).
 *
 * Everything here is a PURE, deterministic draw: a fixed seed yields the exact same cohort every run,
 * which is what keeps the demo replayable and the reload-purge idempotence gate honest — a demo that
 * drew fresh random people each reload would stack cohorts instead of purging and re-seeding the
 * same one. No `Math.random`. This file does NO I/O — persisting a spec (patient + pregnancy +
 * first-visit Hb) is the seeder's job (`seedBackgroundCohort`).
 *
 * ⛔ The weights below are ILLUSTRATIVE demo targets — a plausible Sahel-region ANC population shape,
 * broadly in the spirit of DHS-type maternal-age / parity / anaemia figures. They are NOT validated
 * epidemiology and NOT clinical thresholds (§7): nothing here drives care, it only shapes synthetic
 * demonstration data that never reaches a real deployment (gated by `demoToolsEnabled()`).
 */

/** One outcome of a categorical draw and its (unnormalised) weight. */
export interface Weighted<T> {
  readonly value: T
  readonly weight: number
}

/**
 * Deterministic PRNG (mulberry32) → a reproducible `[0, 1)` stream from a 32-bit seed. A local twin of
 * the one in `diagnostics/durability.ts` (kept per-layer rather than shared, to avoid coupling the demo
 * bundle to the diagnostics module for eight lines). `Math.random` is deliberately NOT used: the demo
 * must render the same cohort every run.
 */
/** ECMAScript ToInt32, the 32-bit wrap mulberry32 relies on. */
function toInt32(n: number): number {
  const truncated = Math.trunc(n)
  const modulo = ((truncated % 4294967296) + 4294967296) % 4294967296
  return modulo >= 2147483648 ? modulo - 4294967296 : modulo
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = toInt32(a)
    a = toInt32(a + 0x6d2b79f5)
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Pick one value from a weighted table using the next number of `rng`. Weights need not sum to 1. A
 * table must be non-empty and carry positive total weight; the final bucket catches any rounding slack
 * so a draw always returns a value.
 */
export function weightedPick<T>(rng: () => number, table: readonly Weighted<T>[]): T {
  if (table.length === 0) throw new Error('weightedPick: empty table')
  let total = 0
  for (const w of table) total += w.weight
  if (total <= 0) throw new Error('weightedPick: non-positive total weight')
  let r = rng() * total
  for (const w of table) {
    r -= w.weight
    if (r < 0) return w.value
  }
  return table[table.length - 1].value // rounding slack → last bucket
}

/** An integer in `[min, max]` inclusive, uniform, from `rng` — used to spread a value within its band. */
function intInRange(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1))
}

/** Pick one element of a non-empty array uniformly from `rng`. */
function pick<T>(rng: () => number, xs: readonly T[]): T {
  return xs[Math.floor(rng() * xs.length)]
}

/** The fixed seed the demo draws its background cohort from — a constant so every load is identical. */
export const DEMO_BACKGROUND_SEED = 0x4b_4c_46_31 // "KLF1"

// Synthetic name pools — common Malian/West African family names and female given names. Names label
// the record; they carry no demographic signal (age/parity/Hb are drawn separately). All patients
// created from these are marked as synthetic demo data and never reach a real deployment.
//
// ⚠️ This pool is DELIBERATELY DISJOINT from every curated/procedural demo surname
// (`DEMO_CURATED_FAMILY_NAMES` in `@kenelafia/domain/demoData`). A background patient must never share a
// surname with a hand-picked one: the demo clinical-smoke e2e clicks `getByText(/Konaté/).first()` to
// open the showcase Konaté and assert the prescription history renders, and a same-named background
// patient (which has no prescriptions) would shadow it and turn `main` red.
// `weightedCohort.test.ts` mechanically proves the disjointness — do NOT add a curated surname here.
export const FAMILY_NAMES = [
  'Kouyaté',
  'Cissoko',
  'Samaké',
  'Tangara',
  'Berthé',
  'Guindo',
  'Dicko',
  'Konaré',
  'Ballo',
  'Sacko',
  'Diakité',
  'Haïdara',
  'Kanouté',
  'Doucouré',
] as const
const FEMALE_GIVEN_NAMES = [
  'Aminata',
  'Fatoumata',
  'Kadiatou',
  'Mariam',
  'Aïssata',
  'Oumou',
  'Rokia',
  'Salimata',
  'Djénéba',
  'Awa',
  'Hawa',
  'Bintou',
  'Nana',
  'Assitan',
] as const

// ── Target distributions, one per axis (see the §7 caveat in the header) ────────────────────────────

/** Maternal-age band at the antenatal visit (years), weighted young as in a real ANC file. */
export const AGE_BANDS: readonly Weighted<readonly [number, number]>[] = [
  { value: [15, 19], weight: 15 },
  { value: [20, 24], weight: 30 },
  { value: [25, 29], weight: 28 },
  { value: [30, 34], weight: 17 },
  { value: [35, 39], weight: 8 },
  { value: [40, 44], weight: 2 },
]

/** Parity (number of PRIOR births). Spread from nulliparous to grand-multipara, tapering off. */
export const PARITY_WEIGHTS: readonly Weighted<number>[] = [
  { value: 0, weight: 25 },
  { value: 1, weight: 22 },
  { value: 2, weight: 20 },
  { value: 3, weight: 15 },
  { value: 4, weight: 10 },
  { value: 5, weight: 5 },
  { value: 6, weight: 3 },
]

/** Gestational-age band (completed weeks) at the FIRST antenatal contact — concentrated mid-pregnancy. */
export const GA_AT_FIRST_CPN_BANDS: readonly Weighted<readonly [number, number]>[] = [
  { value: [6, 13], weight: 20 }, // first trimester (early bookers)
  { value: [14, 27], weight: 55 }, // second trimester — the real-world mode
  { value: [28, 36], weight: 25 }, // third trimester (late bookers)
]

/** Haemoglobin band (g/dL) at first contact — anaemia (Hb < 11) is common in pregnancy here. */
export const HB_BANDS: readonly Weighted<readonly [number, number]>[] = [
  { value: [110, 130], weight: 45 }, // normal (stored ×10 to draw as integers, converted to g/dL below)
  { value: [100, 109], weight: 25 }, // mild anaemia
  { value: [70, 99], weight: 25 }, // moderate anaemia
  { value: [55, 69], weight: 5 }, // severe anaemia
]

/** One drawn background ANC patient — characteristics only; the seeder turns it into records. */
export interface BackgroundPatientSpec {
  readonly family: string
  readonly given: string
  /** Calendar year of birth, derived from the drawn maternal age against `referenceYear`. */
  readonly birthYear: number
  /** Maternal age in years at the visit (the drawn value, kept for the distribution test). */
  readonly ageYears: number
  /** Prior births. `gravida` = this pregnancy + priors. */
  readonly para: number
  readonly gravida: number
  /** Completed weeks of gestation at the first antenatal contact. */
  readonly gaWeeksAtFirstCpn: number
  /** First-contact haemoglobin in g/dL (one decimal). */
  readonly hbGdl: number
}

/**
 * Draw a background ANC cohort of `count` patients from the target distributions, deterministically for
 * a given `seed`. `referenceYear` anchors the age → birthYear conversion (the demo's "today" year), so
 * the ages stay right relative to when the demo runs.
 */
export function generateBackgroundCohort(
  seed: number,
  count: number,
  referenceYear: number,
): BackgroundPatientSpec[] {
  const rng = mulberry32(seed)
  const cohort: BackgroundPatientSpec[] = []
  for (let i = 0; i < count; i++) {
    const family = pick(rng, FAMILY_NAMES)
    const given = pick(rng, FEMALE_GIVEN_NAMES)
    const [ageLo, ageHi] = weightedPick(rng, AGE_BANDS)
    const ageYears = intInRange(rng, ageLo, ageHi)
    const para = weightedPick(rng, PARITY_WEIGHTS)
    const [gaLo, gaHi] = weightedPick(rng, GA_AT_FIRST_CPN_BANDS)
    const gaWeeksAtFirstCpn = intInRange(rng, gaLo, gaHi)
    const [hbLo, hbHi] = weightedPick(rng, HB_BANDS)
    const hbGdl = intInRange(rng, hbLo, hbHi) / 10
    cohort.push({
      family,
      given,
      birthYear: referenceYear - ageYears,
      ageYears,
      para,
      gravida: para + 1, // the current pregnancy sits on top of the prior births
      gaWeeksAtFirstCpn,
      hbGdl,
    })
  }
  return cohort
}
