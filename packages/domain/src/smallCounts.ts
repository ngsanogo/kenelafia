/**
 * Small-count suppression for activity dashboards.
 *
 * Cohort research export already applies k-anonymity (`DEFAULT_K = 5`). Facility activity charts
 * must not let an operator isolate one patient by stacking filters either: any cell whose count is
 * positive but below the floor is suppressed.
 */

/** Product floor — same order as research export k. */
export const ACTIVITY_SMALL_COUNT_FLOOR = 5

export type CountCell = { key: string; count: number }

export interface SmallCountResult {
  /** Cells kept as published (count === 0 or count ≥ floor). */
  published: CountCell[]
  /** Cells hidden because 0 < count < floor. */
  suppressed: CountCell[]
  floor: number
}

/**
 * Suppress positive counts below `floor`. Zero stays visible (an empty day is not identifying).
 */
export function suppressSmallCounts(
  cells: readonly CountCell[],
  floor: number = ACTIVITY_SMALL_COUNT_FLOOR,
): SmallCountResult {
  const published: CountCell[] = []
  const suppressed: CountCell[] = []
  for (const cell of cells) {
    if (cell.count > 0 && cell.count < floor) suppressed.push(cell)
    else published.push(cell)
  }
  return { published, suppressed, floor }
}

/** True when a raw count may be shown on an activity surface. */
export function isPublishableCount(count: number, floor: number = ACTIVITY_SMALL_COUNT_FLOOR): boolean {
  return count === 0 || count >= floor
}

export type RolledUpCounts =
  | { rows: CountCell[]; other: null }
  | { rows: CountCell[]; other: { count: number } }
  | { rows: CountCell[]; other: { belowFloor: true } }

/**
 * Publish one breakdown (by day, by clinician, …) without isolating anyone.
 *
 * Hiding a small cell is not enough on its own: the screen also shows the total, and `total − the
 * visible cells` hands the hidden count straight back. So the small cells are ROLLED UP into one
 * "other" row, and when their sum is itself below the floor the smallest published cells are folded
 * in until it is not (complementary suppression). The "other" row then states its true sum, which is
 * publishable, and no single small cell can be recovered by subtraction.
 *
 * When even the whole breakdown is below the floor, nothing is stated: `other` is `belowFloor`.
 * Zero cells stay visible (an empty day identifies no one).
 *
 * Call it on the breakdown AFTER every filter has been applied — suppression of a total that was
 * computed over a wider filter does not protect the narrower view someone stacks next.
 */
export function rollUpSmallCounts(
  cells: readonly CountCell[],
  floor: number = ACTIVITY_SMALL_COUNT_FLOOR,
): RolledUpCounts {
  const { published, suppressed } = suppressSmallCounts(cells, floor)
  if (suppressed.length === 0) return { rows: published, other: null }

  let merged = suppressed.reduce((n, c) => n + c.count, 0)
  const keep = [...published]
  // Smallest positive published cells first: the least information lost per fold.
  const foldable = keep
    .filter((c) => c.count > 0)
    .sort((a, b) => a.count - b.count || a.key.localeCompare(b.key))
  const folded = new Set<string>()
  for (const cell of foldable) {
    if (merged >= floor) break
    merged += cell.count
    folded.add(cell.key)
  }
  const rows = keep.filter((c) => !folded.has(c.key))
  return merged >= floor ? { rows, other: { count: merged } } : { rows, other: { belowFloor: true } }
}
