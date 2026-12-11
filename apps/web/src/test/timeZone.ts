import { afterEach, beforeEach, vi } from 'vitest'

/** Pin `TZ` for the enclosing describe/file — civil dates depend on zone. */
export function inTimeZone(zone: string): void {
  beforeEach(() => {
    vi.stubEnv('TZ', zone)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })
}
