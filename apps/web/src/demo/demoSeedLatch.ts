/**
 * One-at-a-time gate for the post-login demo patient seed in `App.tsx`.
 *
 * The seed effect's dependencies (`session`, `runtime`, `indexReady`) can change identity while the
 * seed is in flight. Without releasing the latch on cancel, the remount sees "already started" and
 * the demo-patients splash stays forever — even when the cohort is already in IndexedDB.
 */
export type DemoSeedLatch = { current: boolean }

export type DemoSeedAttempt = {
  /** Effect cleanup: abandon this attempt and let a remount begin again. */
  cancel: () => void
  /** True after {@link cancel}; success handlers must not open the workspace for this attempt. */
  readonly abandoned: boolean
}

/** Begin a seed attempt, or `null` when one is already in flight for this mount cycle. */
export function beginDemoSeed(latch: DemoSeedLatch): DemoSeedAttempt | null {
  if (latch.current) return null
  latch.current = true
  let abandoned = false
  return {
    cancel() {
      abandoned = true
      latch.current = false
    },
    get abandoned() {
      return abandoned
    },
  }
}
