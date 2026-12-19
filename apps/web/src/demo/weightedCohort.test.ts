import { DEMO_CURATED_FAMILY_NAMES } from '@kenelafia/domain/demoData'
import { describe, expect, it } from 'vitest'
import {
  AGE_BANDS,
  FAMILY_NAMES,
  GA_AT_FIRST_CPN_BANDS,
  HB_BANDS,
  PARITY_WEIGHTS,
  generateBackgroundCohort,
  mulberry32,
  weightedPick,
  type BackgroundPatientSpec,
  type Weighted,
} from './weightedCohort'

const REF_YEAR = 2026

/** Normalised target proportion for each labelled bucket of a weighted table. */
function targets<T>(table: readonly Weighted<T>[], label: (v: T) => string): Map<string, number> {
  const total = table.reduce((n, w) => n + w.weight, 0)
  const m = new Map<string, number>()
  for (const w of table) m.set(label(w.value), (m.get(label(w.value)) ?? 0) + w.weight / total)
  return m
}

/** Assert each bucket's observed share is within `tol` of its target share. */
function expectDistribution(
  observed: readonly string[],
  target: Map<string, number>,
  tol: number,
): void {
  const counts = new Map<string, number>()
  for (const b of observed) counts.set(b, (counts.get(b) ?? 0) + 1)
  for (const [bucket, share] of target) {
    const got = (counts.get(bucket) ?? 0) / observed.length
    expect(
      Math.abs(got - share),
      `bucket ${bucket}: got ${got.toFixed(3)}, target ${share.toFixed(3)}`,
    ).toBeLessThan(tol)
  }
}

const bandLabel = (v: readonly [number, number]): string => `${v[0]}-${v[1]}`
const inBand = (n: number, band: readonly [number, number]): boolean => n >= band[0] && n <= band[1]

describe('mulberry32', () => {
  it('keeps the 32-bit wrap the demo cohort and the sync simulation already rely on', () => {
    const rng = mulberry32(1)
    expect([rng(), rng(), rng(), rng(), rng(), rng()]).toEqual([
      0.6270739405881613, 0.002735721180215478, 0.5274470399599522, 0.9810509674716741,
      0.9683778982143849, 0.281103502959013,
    ])
  })
})

describe('weightedPick', () => {
  it('honours the weights across many draws (a 90/10 table lands near 90/10)', () => {
    const rng = mulberry32(1)
    const table: Weighted<'a' | 'b'>[] = [
      { value: 'a', weight: 90 },
      { value: 'b', weight: 10 },
    ]
    let a = 0
    for (let i = 0; i < 5000; i++) if (weightedPick(rng, table) === 'a') a++
    expect(Math.abs(a / 5000 - 0.9)).toBeLessThan(0.03)
  })
  it('refuses an empty or zero-weight table (fail-closed, never a silent default)', () => {
    expect(() => weightedPick(mulberry32(1), [])).toThrow(/empty table/)
    expect(() => weightedPick(mulberry32(1), [{ value: 'x', weight: 0 }])).toThrow(
      /non-positive total weight/,
    )
  })
})

describe('generateBackgroundCohort — deterministic at a fixed seed', () => {
  it('renders the exact same cohort for the same seed (replayable demo)', () => {
    const a = generateBackgroundCohort(1234, 50, REF_YEAR)
    const b = generateBackgroundCohort(1234, 50, REF_YEAR)
    expect(a).toEqual(b)
  })
  it('renders a different cohort for a different seed', () => {
    const a = generateBackgroundCohort(1, 50, REF_YEAR)
    const b = generateBackgroundCohort(2, 50, REF_YEAR)
    expect(a).not.toEqual(b)
  })
})

describe('generateBackgroundCohort — matches the target distributions (tolerance)', () => {
  // A large cohort makes sampling error small; the draw is deterministic, so the tolerance is a real
  // guard, not luck. 4 percentage points is comfortably above the ~1pp sampling error at N = 4000.
  const N = 4000
  const TOL = 0.04
  const cohort = generateBackgroundCohort(20260731, N, REF_YEAR)

  const bandOf = (bands: readonly Weighted<readonly [number, number]>[], n: number): string => {
    const hit = bands.find((b) => inBand(n, b.value))
    if (!hit) throw new Error(`value ${n} fell outside every band`)
    return bandLabel(hit.value)
  }

  it('age at visit follows AGE_BANDS', () => {
    expectDistribution(
      cohort.map((p) => bandOf(AGE_BANDS, p.ageYears)),
      targets(AGE_BANDS, bandLabel),
      TOL,
    )
  })
  it('parity follows PARITY_WEIGHTS', () => {
    expectDistribution(
      cohort.map((p) => String(p.para)),
      targets(PARITY_WEIGHTS, String),
      TOL,
    )
  })
  it('gestational age at first CPN follows GA_AT_FIRST_CPN_BANDS', () => {
    expectDistribution(
      cohort.map((p) => bandOf(GA_AT_FIRST_CPN_BANDS, p.gaWeeksAtFirstCpn)),
      targets(GA_AT_FIRST_CPN_BANDS, bandLabel),
      TOL,
    )
  })
  it('haemoglobin follows HB_BANDS', () => {
    expectDistribution(
      cohort.map((p) => bandOf(HB_BANDS, Math.round(p.hbGdl * 10))),
      targets(HB_BANDS, bandLabel),
      TOL,
    )
  })
})

describe('background family names never collide with a curated/procedural demo surname', () => {
  // The invariant that keeps the demo clinical-smoke e2e honest: `getByText(/Konaté/).first()` must
  // resolve to the SHOWCASE Konaté (which has a prescription history), never to a look-alike
  // background patient (which has none) that would shadow the hero and keep the prescriptions-history
  // heading from rendering. The forbidden set is derived from the domain source of truth, so a
  // surname added to `DEMO_PATIENTS` or the bulk pool later is covered here without touching this test.
  const forbidden = new Set(DEMO_CURATED_FAMILY_NAMES)

  it('the static pool is disjoint from DEMO_CURATED_FAMILY_NAMES', () => {
    const collisions = FAMILY_NAMES.filter((name) => forbidden.has(name))
    expect(
      collisions,
      `background surnames reused from curated demo data: ${collisions.join(', ')}`,
    ).toEqual([])
  })

  it('no drawn cohort produces a curated surname, at any seed or size', () => {
    // Large draw across several seeds: were the generator ever to derive a name outside the literal pool,
    // a static pool check would miss it — this exercises the actual output the seeder persists.
    for (const seed of [1, 42, DEMO_CURATED_FAMILY_NAMES.length, 20260731]) {
      const drawn = generateBackgroundCohort(seed, 2000, REF_YEAR).map((p) => p.family)
      const collisions = [...new Set(drawn.filter((name) => forbidden.has(name)))]
      expect(collisions, `seed ${seed} drew curated surnames: ${collisions.join(', ')}`).toEqual([])
    }
  })
})

describe('generateBackgroundCohort — every spec is coherent', () => {
  it('keeps gravida = para + 1 and every value inside its declared range', () => {
    const cohort: BackgroundPatientSpec[] = generateBackgroundCohort(7, 300, REF_YEAR)
    for (const p of cohort) {
      expect(p.gravida).toBe(p.para + 1)
      expect(p.ageYears).toBeGreaterThanOrEqual(15)
      expect(p.ageYears).toBeLessThanOrEqual(44)
      expect(p.birthYear).toBe(REF_YEAR - p.ageYears)
      expect(p.gaWeeksAtFirstCpn).toBeGreaterThanOrEqual(6)
      expect(p.gaWeeksAtFirstCpn).toBeLessThanOrEqual(36)
      expect(p.hbGdl).toBeGreaterThanOrEqual(5.5)
      expect(p.hbGdl).toBeLessThanOrEqual(13.0)
    }
  })
})
