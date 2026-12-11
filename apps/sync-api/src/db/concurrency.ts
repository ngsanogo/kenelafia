/**
 * Bounded-concurrency fan-out over an array of independent async tasks.
 *
 * Sits between the two extremes that both hurt on a bulk delete/erasure:
 *   - a sequential `for (…) await` wastes the whole per-item round-trip latency (N × RTT);
 *   - an unbounded `Promise.all(items.map(fn))` opens one in-flight operation per item — thousands of
 *     object-store sockets and SQL connections on a large subject erasure, exhausting the pool.
 *
 * Results are returned in INPUT order regardless of completion order, so a caller can pair them back
 * with `items` by index.
 *
 * Fail-loud: the first rejection propagates (like `Promise.all`) and no FURTHER item is started —
 * a caller that must not lose a failure keeps the throw. A caller that wants a per-item outcome
 * instead of an abort makes its `fn` RESOLVE to a result object rather than reject (the attachment
 * purge does exactly this: a store that refuses a delete resolves to `false`, it never throws).
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`mapWithConcurrency: limit must be an integer >= 1, got ${String(limit)}`)
  }
  const results = new Array<R>(items.length)
  let next = 0
  let aborted = false
  async function worker(): Promise<void> {
    // A shared cursor rather than a fixed partition: a slow item does not stall the workers that
    // could be draining the rest of the queue.
    while (!aborted) {
      const index = next++
      if (index >= items.length) return
      try {
        results[index] = await fn(items[index], index)
      } catch (err) {
        aborted = true // stop the sibling workers from starting new items after a failure
        throw err
      }
    }
  }
  // Never spawn more workers than there are items (an empty list spawns none and returns []).
  const workerCount = Math.min(limit, items.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return results
}
