/**
 * Process-local auth refusal counters for Prometheus — no patient data, no identifiers.
 * Scraped via `/metrics`; counters reset on process restart (fine for rate-of-change alerts).
 */

const counts = new Map<string, number>()

/** Cap distinct label values so a typo flood cannot grow the map without bound. */
const MAX_CODES = 64

export function noteAuthSignal(code: string): void {
  if (counts.size >= MAX_CODES && !counts.has(code)) return
  counts.set(code, (counts.get(code) ?? 0) + 1)
}

/** Samples for the exposition helper — empty when nothing has been refused yet. */
export function authSignalSamples(): { labels: { code: string }; value: number }[] {
  return [...counts.entries()].map(([code, value]) => ({ labels: { code }, value }))
}

/** Test seam: clear between cases. */
export function resetAuthSignalsForTests(): void {
  counts.clear()
}
