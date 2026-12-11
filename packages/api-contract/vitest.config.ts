import { defineConfig } from 'vitest/config'
import { createNodeVitestConfig } from '@kenelafia/config/vitest/node'

// Shared preset: 20 s timeouts (5 s defaults flake under load) and CI JUnit.
export default defineConfig(
  createNodeVitestConfig({
    test: {
      coverage: {
        provider: 'v8',
        thresholds: {
          statements: 92,
          branches: 88,
          functions: 95,
          lines: 96,
        },
      },
    },
  }),
)
