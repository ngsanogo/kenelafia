import { defineConfig } from 'vitest/config'
import { createNodeVitestConfig } from '@kenelafia/config/vitest/node'

// Coverage floors extend the ratchet to the shared core: thresholds apply to
// suite-exercised files only (Vitest default instrumentation), at the last measure rounded down.
// A ratchet, never a target — raise it when coverage climbs, never lower it to pass a change that
// deleted tests.
export default defineConfig(
  createNodeVitestConfig({
    test: {
      coverage: {
        provider: 'v8',
        thresholds: {
          statements: 97,
          branches: 93,
          functions: 96,
          lines: 97,
        },
      },
    },
  }),
)
