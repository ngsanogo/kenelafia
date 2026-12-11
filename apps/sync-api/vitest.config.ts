import { defineConfig } from 'vitest/config'
import { createNodeVitestConfig } from '@kenelafia/config/vitest/node'

export default defineConfig(
  createNodeVitestConfig({
    test: {
      globalSetup: ['./vitest.globalSetup.ts'],
      teardownTimeout: 120_000,
      setupFiles: ['./vitest.setup.ts'],
      // Coverage thresholds ratchet suite-exercised server code (see `pnpm test:server`).
      coverage: {
        provider: 'v8',
        thresholds: {
          statements: 84,
          branches: 75,
          functions: 90,
          lines: 89,
        },
      },
    },
  }),
)
